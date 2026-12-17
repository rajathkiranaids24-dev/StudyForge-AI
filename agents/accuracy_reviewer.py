"""Agent 3: Accuracy Reviewer — Independent RAG verification, A2A SME consultation & revision loop."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from google.genai import types as genai_types
from pydantic import BaseModel
from sqlalchemy import text

from agents.quiz_creator import revise_question_with_feedback
from services.a2a_service import consult_subject_matter_expert
from services.database_service import get_engine
from services.rag_service import retrieve_chunks_for_queries, retrieve_relevant_chunks
from utils.config import extract_json, generate_with_model_fallback, get_gemini_client


class NotesReviewSchema(BaseModel):
    status: str
    confidenceScore: int
    isFactuallySupported: bool
    reviewerFeedback: str


class QuestionReviewSchema(BaseModel):
    status: str
    confidenceScore: int
    isFactuallySupported: bool
    isAmbiguous: bool
    isDuplicate: bool
    requiresSpecialistCheck: bool
    reviewerFeedback: str


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _norm_conf(raw: Any) -> int:
    num = float(raw or 0)
    scaled = round(num * 100) if 0 < num <= 1 else round(num)
    return max(0, min(100, int(scaled)))


def review_study_notes_accuracy(
    *,
    package_id: str,
    document_id: str,
    notes: dict[str, Any],
) -> dict[str, Any]:
    get_gemini_client()
    query = f"{notes.get('overview', '')} " + " ".join(
        d.get("term", "") for d in notes.get("definitions", [])
    )
    evidence = retrieve_relevant_chunks([document_id], query.strip() or "overview", top_k=8)
    ev_block = "\n\n".join(
        f"[Doc: {c['documentId']} | Chunk ID: {c['id']} | Page {c['pageNumber']} | Sim {c['similarity']}]\n{c['content']}"
        for c in evidence
    )
    sections_txt = "\n".join(
        f"- {s.get('title')} (p.{s.get('sourcePages')}): {s.get('summary')}" for s in notes.get("sections", [])
    )
    defs_txt = "\n".join(
        f"- {d.get('term')} (p.{d.get('pageNumber')}): {d.get('definition')}"
        for d in notes.get("definitions", [])
    )

    prompt = (
        f"Review these generated study notes for factual grounding against the retrieved course passages.\n\n"
        f"Overview:\n{notes.get('overview', '')}\n\nSections:\n{sections_txt}\n\nDefinitions:\n{defs_txt}\n\n"
        f"Retrieved Course Passages:\n{ev_block}\n\n"
        "Verify whether the notes stay faithful to the uploaded material without hallucinated facts."
    )

    response = generate_with_model_fallback(
        contents=prompt,
        config=genai_types.GenerateContentConfig(
            system_instruction="You are Agent 3 (Accuracy Reviewer). Audit generated study notes strictly against retrieved course passages.",
            response_mime_type="application/json",
            response_schema=NotesReviewSchema,
        ),
    )
    verdict = extract_json(response.text, "Agent 3: Study Notes Review")
    status = verdict.get("status")
    if status not in {"Verified", "Needs Revision", "Unsupported", "Rejected"}:
        status = "Verified"
    score = _norm_conf(verdict.get("confidenceScore"))
    feedback = str(verdict.get("reviewerFeedback") or "Grounded in course passages.")

    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(
            text(
                """INSERT INTO accuracy_reviews
                   (id, package_id, question_id, review_target, status, confidence_score,
                    is_factually_supported, is_ambiguous, is_duplicate, reviewer_feedback,
                    retrieved_evidence_json, a2a_consulted, iteration, created_at)
                   VALUES (:id, :pid, NULL, 'notes', :st, :sc, :supp, 0, 0, :fb, :ev, 0, 1, :now)"""
            ),
            {
                "id": str(uuid.uuid4()),
                "pid": package_id,
                "st": status,
                "sc": score,
                "supp": 1 if verdict.get("isFactuallySupported", True) else 0,
                "fb": feedback,
                "ev": json.dumps(
                    [
                        {
                            "documentId": c["documentId"],
                            "chunkId": c["id"],
                            "pageNumber": c["pageNumber"],
                            "sectionTitle": c["sectionTitle"],
                            "similarity": c["similarity"],
                            "excerpt": c["content"][:260],
                        }
                        for c in evidence[:4]
                    ]
                ),
                "now": _utc_now(),
            },
        )
        conn.execute(
            text("UPDATE generated_notes SET verification_notes = :vn WHERE package_id = :pid"),
            {"vn": f"{status} ({score}% confidence): {feedback}", "pid": package_id},
        )
    return {"status": status, "confidenceScore": score, "feedback": feedback}


def _evaluate_single_question(
    *,
    question: dict[str, Any],
    evidence_chunks: list[dict[str, Any]],
    other_questions: list[str],
) -> dict[str, Any]:
    get_gemini_client()
    ev_block = "\n\n".join(
        f"[Evidence {i + 1} | Doc: {c['documentId']} | Chunk ID: {c['id']} | Page {c['pageNumber']} | Sim {c['similarity']}]\n{c['content']}"
        for i, c in enumerate(evidence_chunks)
    )
    others_txt = "\n".join(f"{i + 1}. {q}" for i, q in enumerate(other_questions)) or "None."
    prompt = (
        f"Evaluate this quiz question strictly against the retrieved course evidence.\n\n"
        f"Question ({question['questionType']}, {question['difficulty']}, Topic: {question.get('topic')}):\n"
        f"{question['questionText']}\n"
        f"Options: {question.get('options', [])}\n"
        f"Proposed Correct Answer: {question['correctAnswer']}\n"
        f"Proposed Explanation: {question.get('explanation', '')}\n"
        f"Claimed Source Pages: {question.get('pageNumbers', [1])}\n\n"
        f"Other Questions in This Quiz:\n{others_txt}\n\n"
        f"Retrieved Course Passages (PRIMARY SOURCE OF TRUTH):\n{ev_block}\n\n"
        "Check factual support, explanation accuracy, MCQ single-correct-answer integrity, ambiguity, and duplication.\n"
        'Statuses: "Verified", "Needs Revision", "Unsupported", "Rejected".'
    )

    response = generate_with_model_fallback(
        contents=prompt,
        config=genai_types.GenerateContentConfig(
            system_instruction=(
                "You are Agent 3 (Accuracy Reviewer) in StudyForge AI. Be rigorous and evidence-driven. "
                "Never allow unsupported or ambiguous questions to silently pass as Verified."
            ),
            response_mime_type="application/json",
            response_schema=QuestionReviewSchema,
        ),
    )
    verdict = extract_json(response.text, "Agent 3: Question Verification")
    status = verdict.get("status")
    if status not in {"Verified", "Needs Revision", "Unsupported", "Rejected"}:
        status = "Needs Revision"

    if question["questionType"] == "mcq":
        opts = question.get("options") or []
        ans_l = str(question.get("correctAnswer") or "").strip().lower()
        matches = [o for o in opts if o.strip().lower() == ans_l]
        if len(opts) != 4 or len(matches) != 1:
            status = "Needs Revision"
            verdict["isAmbiguous"] = True
            verdict["reviewerFeedback"] = (
                f"{verdict.get('reviewerFeedback', '')} | Structural check: MCQ must have 4 options and 1 exact matching answer."
            )

    verdict["status"] = status
    verdict["confidenceScore"] = _norm_conf(verdict.get("confidenceScore"))
    return verdict


def run_accuracy_review_and_revision_loop(
    *,
    package_id: str,
    document_id: str,
    subject_area: str,
    quiz_id: str,
    max_retries: int = 2,
    enable_a2a: bool = True,
    on_progress: Callable[[str], None] | None = None,
) -> dict[str, int]:
    eng = get_engine()
    with eng.connect() as conn:
        q_rows = [
            dict(r)
            for r in conn.execute(
                text(
                    """SELECT q.*, e.explanation_text, e.supporting_quote, e.page_numbers_json
                       FROM quiz_questions q
                       LEFT JOIN answer_explanations e ON e.question_id = q.id
                       WHERE q.quiz_id = :qid
                       ORDER BY q.question_index ASC"""
                ),
                {"qid": quiz_id},
            ).mappings().all()
        ]

    if not q_rows:
        return {"totalQuestions": 0, "verifiedCount": 0, "revisedCount": 0, "unsupportedCount": 0, "a2aConsultations": 0}

    if on_progress:
        on_progress(f"Retrieving RAG evidence passages for {len(q_rows)} questions...")

    queries = [f"{r['topic']}: {r['question_text']} {r['correct_answer']}" for r in q_rows]
    initial_batches = retrieve_chunks_for_queries([document_id], queries, top_k=4)

    verified_count = 0
    revised_count = 0
    unsupported_count = 0
    a2a_calls = 0
    all_texts = [str(r["question_text"]) for r in q_rows]
    max_attempts = max(1, min(4, max_retries + 1))

    for idx, row in enumerate(q_rows):
        current_q = {
            "questionType": row["question_type"],
            "difficulty": row["difficulty"],
            "topic": row["topic"],
            "questionText": row["question_text"],
            "options": json.loads(row["options_json"]) if row.get("options_json") else [],
            "correctAnswer": row["correct_answer"],
            "explanation": row.get("explanation_text") or "",
            "supportingQuote": row.get("supporting_quote") or "",
            "pageNumbers": json.loads(row["page_numbers_json"]) if row.get("page_numbers_json") else [1],
        }
        others = [t for i, t in enumerate(all_texts) if i != idx]
        final_status = "Unsupported"
        final_conf = 0
        was_revised = False
        iterations_used = 0

        for attempt in range(1, max_attempts + 1):
            iterations_used = attempt
            if on_progress:
                on_progress(f"Verifying Q{idx + 1}/{len(q_rows)} (Pass {attempt}/{max_attempts})...")

            evidence = (
                initial_batches[idx]
                if attempt == 1
                else retrieve_relevant_chunks(
                    [document_id],
                    f"{current_q['topic']}: {current_q['questionText']} {current_q['correctAnswer']}",
                    top_k=4,
                )
            )

            try:
                verdict = _evaluate_single_question(
                    question=current_q,
                    evidence_chunks=evidence,
                    other_questions=others,
                )
            except Exception as exc:
                verdict = {
                    "status": "Needs Revision" if attempt < max_attempts else "Unsupported",
                    "confidenceScore": 0,
                    "isFactuallySupported": False,
                    "isAmbiguous": False,
                    "isDuplicate": False,
                    "requiresSpecialistCheck": False,
                    "reviewerFeedback": f"Verification error: {exc}",
                }

            a2a_used = False
            sme_guidance = ""
            should_a2a = enable_a2a and (
                verdict.get("requiresSpecialistCheck")
                or verdict["status"] != "Verified"
                or current_q["difficulty"] == "Hard"
                or idx == 0
            )
            if should_a2a:
                try:
                    sme_call = consult_subject_matter_expert(
                        package_id=package_id,
                        question_id=row["id"],
                        subject_area=subject_area,
                        question_text=current_q["questionText"],
                        correct_answer=current_q["correctAnswer"],
                        explanation=current_q["explanation"],
                        evidence_passages=evidence,
                    )
                    a2a_used = True
                    a2a_calls += 1
                    resp = sme_call["response"]
                    sme_guidance = (
                        f"[A2A SME: {resp.get('subjectAssessment')}] {resp.get('technicalExplanation')} "
                        f"Refinement: {resp.get('suggestedRefinement')}"
                    )
                    if resp.get("subjectAssessment") in (
                        "Insufficient Course Evidence",
                        "Conflict With Course Material",
                    ):
                        verdict["status"] = "Needs Revision" if attempt < max_attempts else "Unsupported"
                        verdict["isFactuallySupported"] = False
                        verdict["confidenceScore"] = min(verdict["confidenceScore"], 55)
                        verdict["reviewerFeedback"] = (
                            f"{verdict['reviewerFeedback']} | A2A Notice: {resp.get('courseMaterialAuthorityNote')}"
                        )
                except Exception:
                    pass

            if not verdict.get("isFactuallySupported") or verdict["confidenceScore"] < 72 or verdict.get("isDuplicate"):
                if verdict["status"] == "Verified":
                    verdict["status"] = "Rejected" if verdict.get("isDuplicate") else "Needs Revision"

            with eng.begin() as conn:
                conn.execute(
                    text(
                        """INSERT INTO accuracy_reviews
                           (id, package_id, question_id, review_target, status, confidence_score,
                            is_factually_supported, is_ambiguous, is_duplicate, reviewer_feedback,
                            retrieved_evidence_json, a2a_consulted, iteration, created_at)
                           VALUES (:id, :pid, :qid, 'question', :st, :sc, :supp, :amb, :dup, :fb,
                                   :ev, :a2a, :iter, :now)"""
                    ),
                    {
                        "id": str(uuid.uuid4()),
                        "pid": package_id,
                        "qid": row["id"],
                        "st": verdict["status"],
                        "sc": verdict["confidenceScore"],
                        "supp": 1 if verdict.get("isFactuallySupported") else 0,
                        "amb": 1 if verdict.get("isAmbiguous") else 0,
                        "dup": 1 if verdict.get("isDuplicate") else 0,
                        "fb": verdict["reviewerFeedback"],
                        "ev": json.dumps(
                            [
                                {
                                    "documentId": c["documentId"],
                                    "chunkId": c["id"],
                                    "pageNumber": c["pageNumber"],
                                    "sectionTitle": c["sectionTitle"],
                                    "similarity": c["similarity"],
                                    "excerpt": c["content"][:280],
                                }
                                for c in evidence
                            ]
                        ),
                        "a2a": 1 if a2a_used else 0,
                        "iter": attempt,
                        "now": _utc_now(),
                    },
                )

            final_status = verdict["status"]
            final_conf = verdict["confidenceScore"]

            if verdict["status"] == "Verified":
                refs = [
                    {
                        "documentId": c["documentId"],
                        "chunkId": c["id"],
                        "pageNumber": c["pageNumber"],
                        "sectionTitle": c["sectionTitle"],
                        "similarity": c["similarity"],
                        "excerpt": c["content"][:220],
                    }
                    for c in evidence[:2]
                ]
                with eng.begin() as conn:
                    conn.execute(
                        text(
                            """UPDATE quiz_questions
                               SET question_text = :qtext, options_json = :opts, correct_answer = :ans,
                                   source_references_json = :refs, verification_status = 'Verified',
                                   confidence_score = :conf, revision_count = :rcnt,
                                   excluded_from_approved = 0, updated_at = :now
                               WHERE id = :qid"""
                        ),
                        {
                            "qtext": current_q["questionText"],
                            "opts": json.dumps(current_q["options"]),
                            "ans": current_q["correctAnswer"],
                            "refs": json.dumps(refs),
                            "conf": final_conf,
                            "rcnt": (iterations_used - 1) if was_revised else 0,
                            "now": _utc_now(),
                            "qid": row["id"],
                        },
                    )
                    conn.execute(
                        text(
                            """UPDATE answer_explanations
                               SET explanation_text = :exp, supporting_quote = :qt,
                                   page_numbers_json = :pages, updated_at = :now
                               WHERE question_id = :qid"""
                        ),
                        {
                            "exp": current_q["explanation"],
                            "qt": current_q["supportingQuote"],
                            "pages": json.dumps(current_q["pageNumbers"]),
                            "now": _utc_now(),
                            "qid": row["id"],
                        },
                    )
                break

            if attempt < max_attempts:
                prev_q = current_q["questionText"]
                prev_a = current_q["correctAnswer"]
                try:
                    revised = revise_question_with_feedback(
                        original_question=current_q,
                        reviewer_feedback=verdict["reviewerFeedback"],
                        sme_guidance=sme_guidance,
                        evidence_chunks=evidence,
                        existing_question_texts=others,
                    )
                    was_revised = True
                    current_q = revised
                    with eng.begin() as conn:
                        conn.execute(
                            text(
                                """INSERT INTO revision_history
                                   (id, package_id, question_id, iteration, previous_question,
                                    previous_answer, reviewer_feedback, revised_question,
                                    revised_answer, outcome_status, created_at)
                                   VALUES (:id, :pid, :qid, :iter, :pq, :pa, :fb, :rq, :ra,
                                           'Revised for Re-Review', :now)"""
                            ),
                            {
                                "id": str(uuid.uuid4()),
                                "pid": package_id,
                                "qid": row["id"],
                                "iter": attempt,
                                "pq": prev_q,
                                "pa": prev_a,
                                "fb": verdict["reviewerFeedback"],
                                "rq": revised["questionText"],
                                "ra": revised["correctAnswer"],
                                "now": _utc_now(),
                            },
                        )
                except Exception:
                    pass
            else:
                terminal = "Rejected" if verdict["status"] == "Rejected" else "Unsupported"
                final_status = terminal
                with eng.begin() as conn:
                    conn.execute(
                        text(
                            """UPDATE quiz_questions
                               SET question_text = :qtext, options_json = :opts, correct_answer = :ans,
                                   verification_status = :st, confidence_score = :conf,
                                   revision_count = :rcnt, excluded_from_approved = 1, updated_at = :now
                               WHERE id = :qid"""
                        ),
                        {
                            "qtext": current_q["questionText"],
                            "opts": json.dumps(current_q["options"]),
                            "ans": current_q["correctAnswer"],
                            "st": terminal,
                            "conf": final_conf,
                            "rcnt": (iterations_used - 1) if was_revised else 0,
                            "now": _utc_now(),
                            "qid": row["id"],
                        },
                    )

        if final_status == "Verified":
            verified_count += 1
        else:
            unsupported_count += 1
        if was_revised:
            revised_count += 1

    with eng.begin() as conn:
        conn.execute(
            text(
                """UPDATE generated_quizzes
                   SET total_verified = :ver, total_revised = :rev, total_unsupported = :unsup, updated_at = :now
                   WHERE id = :qid"""
            ),
            {
                "ver": verified_count,
                "rev": revised_count,
                "unsup": unsupported_count,
                "now": _utc_now(),
                "qid": quiz_id,
            },
        )

    return {
        "totalQuestions": len(q_rows),
        "verifiedCount": verified_count,
        "revisedCount": revised_count,
        "unsupportedCount": unsupported_count,
        "a2aConsultations": a2a_calls,
    }
