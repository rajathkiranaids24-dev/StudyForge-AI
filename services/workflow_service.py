"""Multi-agent orchestration & optional n8n webhook notification service."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

import requests
from sqlalchemy import text

from agents.accuracy_reviewer import review_study_notes_accuracy, run_accuracy_review_and_revision_loop
from agents.content_analyst import run_content_analyst_agent
from agents.quiz_creator import run_quiz_creator_agent
from services.database_service import (
    create_study_package,
    get_document,
    get_engine,
    save_generated_notes,
    save_generated_quiz,
    update_package_state,
)
from utils.config import get_n8n_webhook_secret, get_n8n_webhook_url


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _initial_agent_states() -> dict[str, Any]:
    now = datetime.now(timezone.utc).isoformat()
    has_n8n = bool(get_n8n_webhook_url())
    return {
        "contentAnalyst": {"status": "idle", "detail": "Waiting to start", "updatedAt": now},
        "quizCreator": {"status": "idle", "detail": "Waiting for Content Analyst", "updatedAt": now},
        "accuracyReviewer": {"status": "idle", "detail": "Waiting for Quiz Creator", "updatedAt": now},
        "smeAgent": {"status": "standby", "detail": "A2A SME ready", "updatedAt": now},
        "n8nWorkflow": {
            "status": "running",
            "detail": "External n8n webhook configured" if has_n8n else "Python Orchestrator (external n8n unset)",
            "updatedAt": now,
        },
    }


def _append_wf_event(
    exec_db_id: str,
    node: str,
    node_status: str,
    detail: str,
    wf_status: str | None = None,
) -> None:
    eng = get_engine()
    with eng.begin() as conn:
        row = conn.execute(
            text("SELECT events_json, status FROM n8n_workflow_executions WHERE id = :id"),
            {"id": exec_db_id},
        ).mappings().fetchone()
        if not row:
            return
        events = json.loads(row["events_json"]) if row.get("events_json") else []
        events.append({"timestamp": datetime.now(timezone.utc).isoformat(), "node": node, "status": node_status, "detail": detail})
        next_status = wf_status or row["status"]
        completed_at = _utc_now() if next_status in ("completed", "failed") else None
        conn.execute(
            text(
                """UPDATE n8n_workflow_executions
                   SET current_node = :node, status = :st, events_json = :ev,
                       completed_at = COALESCE(:cat, completed_at)
                   WHERE id = :id"""
            ),
            {"node": node, "st": next_status, "ev": json.dumps(events), "cat": completed_at, "id": exec_db_id},
        )


def run_full_generation_pipeline(
    *,
    user_id: str,
    document_id: str,
    document_ids: list[str] | None = None,
    title: str,
    subject_area: str,
    focus_topics: list[str],
    difficulty: str,
    question_count: int,
    question_types: list[str],
    max_retries: int = 2,
    enable_a2a: bool = True,
    on_step: Callable[[int, str], None] | None = None,
) -> str:
    """Execute the full Content Analyst -> Quiz Creator -> Accuracy Reviewer -> Approval Gate pipeline."""
    doc = get_document(document_id)
    if not doc:
        raise ValueError("Selected document was not found.")

    config = {
        "title": title,
        "subjectArea": subject_area,
        "documentIds": document_ids or [document_id],
        "focusTopics": focus_topics,
        "difficulty": difficulty,
        "questionCount": question_count,
        "questionTypes": question_types,
        "maxRetries": max_retries,
        "enableA2A": enable_a2a,
    }

    states = _initial_agent_states()
    pkg_id = create_study_package(
        document_id=document_id,
        created_by=user_id,
        title=title,
        subject_area=subject_area,
        config=config,
        agent_states=states,
    )

    exec_db_id = str(uuid.uuid4())
    exec_id = f"sf_{int(datetime.now().timestamp())}_{exec_db_id[:6]}"
    n8n_url = get_n8n_webhook_url()
    mode = "external_n8n" if n8n_url else "local_webhook_runner"

    eng = get_engine()
    with eng.begin() as conn:
        conn.execute(
            text(
                """INSERT INTO n8n_workflow_executions
                   (id, package_id, execution_id, mode, webhook_url, status, current_node, events_json, started_at)
                   VALUES (:id, :pid, :eid, :mode, :wurl, 'running', 'Pipeline Trigger', :ev, :now)"""
            ),
            {
                "id": exec_db_id,
                "pid": pkg_id,
                "eid": exec_id,
                "mode": mode,
                "wurl": n8n_url or "Python Streamlit Pipeline",
                "ev": json.dumps(
                    [
                        {
                            "timestamp": datetime.now(timezone.utc).isoformat(),
                            "node": "Pipeline Trigger",
                            "status": "completed",
                            "detail": "Triggered Python multi-agent pipeline",
                        }
                    ]
                ),
                "now": _utc_now(),
            },
        )

    try:
        # 1. Content Analyst
        if on_step:
            on_step(15, "Agent 1 (Content Analyst): Retrieving RAG chunks and synthesizing study notes...")
        states["contentAnalyst"] = {"status": "running", "detail": "Synthesizing structured notes", "updatedAt": _utc_now()}
        update_package_state(pkg_id, status="Processing", current_stage="Agent 1: Content Analyst", agent_states=states)

        notes = run_content_analyst_agent(
            document_id=document_id,
            document_ids=document_ids,
            document_title=doc["title"],
            subject_area=subject_area,
            focus_topics=focus_topics,
        )
        save_generated_notes(pkg_id, document_id, notes)
        states["contentAnalyst"] = {
            "status": "completed",
            "detail": f"Generated {len(notes.get('sections', []))} sections, {len(notes.get('definitions', []))} definitions",
            "updatedAt": _utc_now(),
        }
        _append_wf_event(exec_db_id, "Content Analyst", "completed", "Structured study notes generated")

        # 2. Quiz Creator
        if on_step:
            on_step(45, f"Agent 2 (Quiz Creator): Generating {question_count} grounded questions...")
        states["quizCreator"] = {"status": "running", "detail": f"Generating {question_count} questions", "updatedAt": _utc_now()}
        update_package_state(pkg_id, status="Processing", current_stage="Agent 2: Quiz Creator", agent_states=states)

        questions = run_quiz_creator_agent(
            document_id=document_id,
            document_ids=document_ids,
            document_title=doc["title"],
            subject_area=subject_area,
            notes=notes,
            question_count=question_count,
            difficulty=difficulty,
            question_types=question_types,
            focus_topics=focus_topics,
        )
        quiz_id, _saved = save_generated_quiz(
            package_id=pkg_id,
            document_id=document_id,
            title=f"{title} — Assessment",
            difficulty=difficulty,
            questions=questions,
        )
        states["quizCreator"] = {
            "status": "completed",
            "detail": f"Generated {len(questions)} validated questions",
            "updatedAt": _utc_now(),
        }
        _append_wf_event(exec_db_id, "Quiz Creator", "completed", f"Generated {len(questions)} draft questions")

        # 3. Accuracy Reviewer + A2A SME + Revision Loop
        if on_step:
            on_step(70, "Agent 3 (Accuracy Reviewer): Independently verifying notes and questions against RAG...")
        states["accuracyReviewer"] = {"status": "running", "detail": "Verifying accuracy against RAG", "updatedAt": _utc_now()}
        update_package_state(pkg_id, status="Under AI Review", current_stage="Agent 3: Accuracy Reviewer", agent_states=states)

        review_study_notes_accuracy(package_id=pkg_id, document_id=document_id, notes=notes)
        summary = run_accuracy_review_and_revision_loop(
            package_id=pkg_id,
            document_id=document_id,
            subject_area=subject_area,
            quiz_id=quiz_id,
            max_retries=max_retries,
            enable_a2a=enable_a2a,
            on_progress=(lambda msg: on_step(85, f"Agent 3 (Accuracy Reviewer): {msg}")) if on_step else None,
        )

        states["accuracyReviewer"] = {
            "status": "completed",
            "detail": f"Verified {summary['verifiedCount']}/{summary['totalQuestions']} ({summary['revisedCount']} revised)",
            "updatedAt": _utc_now(),
        }
        states["n8nWorkflow"] = {
            "status": "waiting_approval",
            "detail": "Queued for Teacher Approval",
            "updatedAt": _utc_now(),
        }
        update_package_state(
            pkg_id,
            status="Awaiting Teacher Approval",
            current_stage="Human-in-the-Loop: Awaiting Teacher Approval",
            agent_states=states,
        )
        _append_wf_event(
            exec_db_id,
            "Teacher Approval Gate",
            "waiting",
            f"Verified {summary['verifiedCount']}/{summary['totalQuestions']} questions; awaiting teacher approval",
            wf_status="waiting_approval",
        )

        # Optional external n8n webhook notification
        if n8n_url:
            try:
                requests.post(
                    n8n_url,
                    headers={
                        "Content-Type": "application/json",
                        "X-StudyForge-Webhook-Secret": get_n8n_webhook_secret(),
                    },
                    json={"event": "package_ready_for_approval", "packageId": pkg_id, "documentId": document_id, "summary": summary},
                    timeout=5,
                )
            except Exception:
                pass

        if on_step:
            on_step(100, "Multi-agent workflow completed — ready for Teacher Review & Approval.")
        return pkg_id
    except Exception as exc:
        states["n8nWorkflow"] = {"status": "failed", "detail": str(exc), "updatedAt": _utc_now()}
        update_package_state(
            pkg_id,
            current_stage="Workflow Error",
            agent_states=states,
            error_message=str(exc),
        )
        _append_wf_event(exec_db_id, "Error Handler", "failed", str(exc), wf_status="failed")
        raise
