"""Agent 2: Quiz Creator — RAG-grounded quiz generation, validation, and revision."""

from __future__ import annotations

import re
from typing import Any

from google.genai import types as genai_types
from pydantic import BaseModel

from services.rag_service import (
    INSUFFICIENT_INFO_MESSAGE,
    get_all_document_chunks_formatted,
    has_relevant_evidence_for_topic,
    retrieve_relevant_chunks,
)
from utils.config import extract_json, generate_with_model_fallback, get_gemini_client


class QuizQuestionSchema(BaseModel):
    questionType: str
    difficulty: str
    topic: str
    questionText: str
    options: list[str]
    correctAnswer: str
    explanation: str
    supportingQuote: str
    pageNumbers: list[int]


class QuizBatchSchema(BaseModel):
    insufficientInformation: bool
    questions: list[QuizQuestionSchema]


def _normalize_tokens(text: str) -> set[str]:
    cleaned = re.sub(r"[^a-z0-9\s]", " ", text.lower())
    return {w for w in cleaned.split() if len(w) > 2}


def _is_near_duplicate(candidate: str, existing: list[str]) -> bool:
    cand_norm = candidate.strip().lower()
    cand_tok = _normalize_tokens(candidate)
    for ex in existing:
        if ex.strip().lower() == cand_norm:
            return True
        ex_tok = _normalize_tokens(ex)
        if not cand_tok or not ex_tok:
            continue
        inter = len(cand_tok & ex_tok)
        union = len(cand_tok | ex_tok)
        if union > 0 and (inter / union) >= 0.72:
            return True
    return False


def validate_and_sanitize_questions(
    raw_questions: list[dict[str, Any]],
    existing_texts: list[str] | None = None,
) -> list[dict[str, Any]]:
    valid: list[dict[str, Any]] = []
    seen = list(existing_texts or [])

    for raw in raw_questions:
        q_text = str(raw.get("questionText") or "").strip()
        ans = str(raw.get("correctAnswer") or "").strip()
        explanation = str(raw.get("explanation") or "").strip()
        quote = str(raw.get("supportingQuote") or "").strip()

        if len(q_text) < 10 or not ans or not explanation:
            continue
        if _is_near_duplicate(q_text, seen):
            continue

        q_type = raw.get("questionType")
        if q_type not in {"mcq", "true_false", "fill_blank", "short_answer"}:
            q_type = "mcq"

        diff = raw.get("difficulty")
        if diff not in {"Easy", "Medium", "Hard"}:
            diff = "Medium"

        options = [str(o).strip() for o in (raw.get("options") or []) if str(o).strip()]
        norm_ans = ans

        if q_type == "mcq":
            unique_opts: list[str] = []
            seen_opt: set[str] = set()
            for opt in options:
                k = opt.lower()
                if k not in seen_opt:
                    seen_opt.add(k)
                    unique_opts.append(opt)
            if len(unique_opts) < 4:
                continue
            options = unique_opts[:4]
            matches = [o for o in options if o.lower() == ans.lower()]
            if len(matches) == 1:
                norm_ans = matches[0]
            else:
                m = re.match(r"^([A-D])[.):\s]+(.+)$", ans, flags=re.IGNORECASE)
                if m:
                    stripped = m.group(2).strip().lower()
                    m2 = [o for o in options if o.lower() == stripped]
                    if len(m2) == 1:
                        norm_ans = m2[0]
                    else:
                        continue
                else:
                    continue
        elif q_type == "true_false":
            options = ["True", "False"]
            if ans.lower() in {"true", "t"}:
                norm_ans = "True"
            elif ans.lower() in {"false", "f"}:
                norm_ans = "False"
            else:
                continue
        elif q_type == "fill_blank":
            options = []
            if "_" not in q_text:
                continue
        else:
            options = []

        pages = [int(p) for p in (raw.get("pageNumbers") or []) if isinstance(p, (int, float)) and p > 0]
        seen.append(q_text)
        valid.append(
            {
                "questionType": q_type,
                "difficulty": diff,
                "topic": str(raw.get("topic") or "Core Concept").strip(),
                "questionText": q_text,
                "options": options,
                "correctAnswer": norm_ans,
                "explanation": explanation,
                "supportingQuote": quote,
                "pageNumbers": pages or [1],
            }
        )

    return valid


def run_quiz_creator_agent(
    *,
    document_id: str,
    document_ids: list[str] | None = None,
    document_title: str,
    subject_area: str,
    notes: dict[str, Any],
    question_count: int,
    difficulty: str,
    question_types: list[str],
    focus_topics: list[str] | None = None,
) -> list[dict[str, Any]]:
    get_gemini_client()
    target_ids = document_ids if document_ids else [document_id]
    topics = [t.strip() for t in (focus_topics or []) if t.strip()]
    has_focus = len(topics) > 0

    query_text = (
        ", ".join(topics)
        if has_focus
        else (", ".join(e.get("topic", "") for e in notes.get("examTopics", [])) or document_title)
    )
    chunks = retrieve_relevant_chunks(target_ids, query_text, top_k=14)
    if has_focus and not has_relevant_evidence_for_topic(chunks, query_text):
        raise ValueError(INSUFFICIENT_INFO_MESSAGE)
    if len(chunks) < 4 and not has_focus:
        chunks = get_all_document_chunks_formatted(target_ids)[:14]
    if not chunks:
        raise ValueError(INSUFFICIENT_INFO_MESSAGE)

    evidence_block = "\n\n".join(
        f"[Doc: {c['documentId']} | Chunk ID: {c['id']} | Page {c['pageNumber']} | Section: {c['sectionTitle']}]\n{c['content']}"
        for c in chunks
    )
    allowed_types = question_types or ["mcq", "true_false", "fill_blank", "short_answer"]
    diff_inst = (
        "Distribute questions across Easy, Medium, and Hard difficulty levels."
        if difficulty == "Mixed"
        else f'Set every question difficulty to "{difficulty}".'
    )

    collected: list[dict[str, Any]] = []
    for _batch in range(2):
        if len(collected) >= question_count:
            break
        needed = question_count - len(collected)
        avoid_block = (
            "\nAlready generated questions (DO NOT duplicate):\n"
            + "\n".join(f"{i + 1}. {q['questionText']}" for i, q in enumerate(collected))
            if collected
            else ""
        )

        kc_str = "; ".join(f"{k.get('name')} (p.{k.get('pageNumber')})" for k in notes.get("keyConcepts", []))
        def_str = "; ".join(f"{d.get('term')} (p.{d.get('pageNumber')})" for d in notes.get("definitions", []))

        prompt = (
            f'Course Document: "{document_title}" (Document ID: {document_id})\n'
            f"Subject Area: {subject_area}\n"
            f"Requested Question Count: EXACTLY {needed} distinct, non-duplicate questions.\n"
            f"Allowed Question Types: {', '.join(allowed_types)}\n"
            f"Difficulty Requirement: {diff_inst}\n"
            + (f"Focus Topics: {', '.join(topics)}\n" if has_focus else "")
            + f"\nAnalyzed Study Notes Overview:\n{notes.get('overview', '')}\n"
            f"Key Concepts: {kc_str}\n"
            f"Definitions: {def_str}\n\n"
            f"Primary Course Source Passages:\n{evidence_block}\n{avoid_block}\n\n"
            "STRICT GROUNDING RULES:\n"
            "1. Every question, answer, and explanation MUST be directly supported by the passages above.\n"
            '2. If passages lack material for the requested topic, set "insufficientInformation": true.\n'
            '3. For "mcq", provide EXACTLY 4 distinct options with ONLY ONE correct answer matching an option verbatim.\n'
            '4. For "true_false", set options to ["True", "False"] and correctAnswer to "True" or "False".\n'
            '5. For "fill_blank", include "_____" in questionText, options=[], and put missing term in correctAnswer.\n'
            '6. For "short_answer", set options=[] and provide a concise model answer supported by the passages.\n'
            '7. Include verbatim "supportingQuote" and accurate "pageNumbers".'
        )

        response = generate_with_model_fallback(
            contents=prompt,
            config=genai_types.GenerateContentConfig(
                system_instruction=(
                    "You are Agent 2 (Quiz Creator) in StudyForge AI. Generate rigorous, unambiguous, "
                    "strictly source-grounded quiz questions. Never fabricate outside facts."
                ),
                response_mime_type="application/json",
                response_schema=QuizBatchSchema,
            ),
        )
        parsed = extract_json(response.text, "Agent 2: Quiz Creator")
        if parsed.get("insufficientInformation") and not collected:
            raise ValueError(INSUFFICIENT_INFO_MESSAGE)
        validated = validate_and_sanitize_questions(
            parsed.get("questions") or [],
            [q["questionText"] for q in collected],
        )
        collected.extend(validated)

    if not collected:
        raise ValueError(INSUFFICIENT_INFO_MESSAGE)
    return collected[:question_count]


def revise_question_with_feedback(
    *,
    original_question: dict[str, Any],
    reviewer_feedback: str,
    sme_guidance: str = "",
    evidence_chunks: list[dict[str, Any]],
    existing_question_texts: list[str],
) -> dict[str, Any]:
    get_gemini_client()
    evidence_block = "\n\n".join(
        f"[Doc: {c['documentId']} | Chunk ID: {c['id']} | Page {c['pageNumber']} | Section: {c['sectionTitle']}]\n{c['content']}"
        for c in evidence_chunks
    )
    others_txt = "\n".join(f"{i + 1}. {t}" for i, t in enumerate(existing_question_texts))
    prompt = (
        f"Original Question Requiring Revision:\n"
        f"Type: {original_question['questionType']}\n"
        f"Difficulty: {original_question['difficulty']}\n"
        f"Topic: {original_question.get('topic', 'Core Concept')}\n"
        f"Question: {original_question['questionText']}\n"
        f"Options: {original_question.get('options', [])}\n"
        f"Correct Answer: {original_question['correctAnswer']}\n"
        f"Explanation: {original_question.get('explanation', '')}\n\n"
        f"Accuracy Reviewer Feedback:\n{reviewer_feedback}\n\n"
        + (f"Subject Matter Expert (A2A) Guidance:\n{sme_guidance}\n\n" if sme_guidance else "")
        + f"Retrieved Evidence Passages (ONLY source of truth):\n{evidence_block}\n\n"
        f"Other Existing Questions (do NOT duplicate):\n{others_txt}\n\n"
        f"Revise the question, options, answer, and explanation to be strictly verified by the passages above. "
        f'Maintain questionType="{original_question["questionType"]}" and difficulty="{original_question["difficulty"]}".'
    )

    response = generate_with_model_fallback(
        contents=prompt,
        config=genai_types.GenerateContentConfig(
            system_instruction=(
                "You are Agent 2 (Quiz Creator) revising a flagged question based on Accuracy Reviewer feedback."
            ),
            response_mime_type="application/json",
            response_schema=QuizQuestionSchema,
        ),
    )
    revised_raw = extract_json(response.text, "Agent 2: Quiz Revision")
    revised_raw["questionType"] = original_question["questionType"]
    revised_raw["difficulty"] = original_question["difficulty"]

    validated = validate_and_sanitize_questions([revised_raw], existing_question_texts)
    if validated:
        return validated[0]
    return {
        **revised_raw,
        "options": revised_raw.get("options") or original_question.get("options", []),
        "pageNumbers": revised_raw.get("pageNumbers")
        or [c["pageNumber"] for c in evidence_chunks[:2]]
        or [1],
    }
