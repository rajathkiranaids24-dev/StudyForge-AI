"""A2A Subject Matter Expert service client & Streamlit-compatible local A2A protocol handler."""

from __future__ import annotations

import json
import time
import uuid
from datetime import datetime, timezone
from typing import Any

import requests
from google.genai import types as genai_types
from pydantic import BaseModel, Field
from sqlalchemy import text

from services.database_service import get_engine
from utils.config import extract_json, generate_with_model_fallback, get_a2a_sme_url, get_gemini_client


class SMEResponseSchema(BaseModel):
    subjectAssessment: str = Field(
        description='One of: "Supports Course Material", "Clarification Needed", "Insufficient Course Evidence", "Conflict With Course Material".'
    )
    technicalExplanation: str
    terminologyClarification: str
    courseMaterialAuthorityNote: str
    suggestedRefinement: str
    confidenceScore: int = Field(ge=0, le=100)


def build_local_sme_agent_card() -> dict[str, Any]:
    return {
        "name": "StudyForge Subject Matter Expert Agent",
        "description": (
            "Subject Matter Expert service providing technical concept verification, "
            "terminology disambiguation, and course-grounded validation."
        ),
        "url": get_a2a_sme_url() or "in-process://studyforge-sme-a2a",
        "version": "1.0.0",
        "protocolVersion": "0.2.1",
        "provider": {"organization": "StudyForge AI Multi-Agent Platform"},
        "capabilities": {"streaming": False, "pushNotifications": False, "stateTransitionHistory": True},
        "defaultInputModes": ["application/json", "text/plain"],
        "defaultOutputModes": ["application/json"],
        "skills": [
            {
                "id": "verify-technical-concept",
                "name": "Technical Concept & Terminology Verification",
                "description": "Evaluates domain questions strictly against retrieved course passages.",
            }
        ],
    }


def probe_a2a_status() -> dict[str, Any]:
    ext_url = get_a2a_sme_url()
    if ext_url:
        card_url = f"{ext_url}/.well-known/agent.json"
        started = time.perf_counter()
        try:
            res = requests.get(card_url, headers={"Accept": "application/json"}, timeout=4)
            latency_ms = int((time.perf_counter() - started) * 1000)
            if res.ok:
                return {
                    "online": True,
                    "mode": "external_http_a2a",
                    "cardUrl": card_url,
                    "latencyMs": latency_ms,
                    "card": res.json(),
                }
            return {
                "online": False,
                "mode": "external_http_a2a",
                "cardUrl": card_url,
                "error": f"HTTP {res.status_code}",
            }
        except Exception as exc:
            return {
                "online": False,
                "mode": "external_http_a2a",
                "cardUrl": card_url,
                "error": str(exc),
            }

    return {
        "online": True,
        "mode": "python_in_process_a2a",
        "cardUrl": "in-process://studyforge-sme-a2a/.well-known/agent.json",
        "latencyMs": 1,
        "card": build_local_sme_agent_card(),
    }


def _run_local_sme_task(data_part: dict[str, Any]) -> dict[str, Any]:
    get_gemini_client()
    subject_area = str(data_part.get("subjectArea") or "Academic Subject")
    question_text = str(data_part.get("questionText") or "")
    correct_answer = str(data_part.get("correctAnswer") or "")
    explanation = str(data_part.get("explanation") or "")
    evidence = data_part.get("evidencePassages") or []

    evidence_block = "\n\n".join(
        f"[Passage {i + 1} | Doc: {e.get('documentId')} | Page {e.get('pageNumber')} | Sim: {e.get('similarity')}]\n{e.get('content')}"
        for i, e in enumerate(evidence)
    )

    prompt = (
        f"Subject Area: {subject_area}\n\n"
        f"Candidate Quiz Question:\n{question_text}\n\n"
        f"Proposed Correct Answer:\n{correct_answer}\n\n"
        f"Proposed Explanation:\n{explanation}\n\n"
        f"Retrieved Course Material Passages (PRIMARY SOURCE OF TRUTH):\n{evidence_block or 'No passages retrieved.'}\n\n"
        "Evaluate technical accuracy, resolve ambiguous terminology, and confirm strict faithfulness to the passages. "
        'NEVER override the uploaded material. If evidence is missing, state "Insufficient Course Evidence".'
    )

    response = generate_with_model_fallback(
        contents=prompt,
        config=genai_types.GenerateContentConfig(
            system_instruction=(
                "You are a Subject Matter Expert Agent communicating over the A2A protocol. "
                "The uploaded course material is ALWAYS the primary source of truth."
            ),
            response_mime_type="application/json",
            response_schema=SMEResponseSchema,
        ),
    )
    parsed = extract_json(response.text, "A2A Subject Matter Expert Agent")
    conf = int(parsed.get("confidenceScore") or 0)
    parsed["confidenceScore"] = max(0, min(100, conf))
    return parsed


def consult_subject_matter_expert(
    *,
    package_id: str,
    question_id: str,
    subject_area: str,
    question_text: str,
    correct_answer: str,
    explanation: str,
    evidence_passages: list[dict[str, Any]],
) -> dict[str, Any]:
    """Consult external A2A SME HTTP service if configured, else run in-process A2A protocol."""
    ext_url = get_a2a_sme_url()
    interaction_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    task_id = str(uuid.uuid4())

    rpc_payload = {
        "jsonrpc": "2.0",
        "id": str(uuid.uuid4()),
        "method": "tasks/send",
        "params": {
            "id": task_id,
            "message": {
                "role": "user",
                "parts": [
                    {"type": "text", "text": f"Verify technical accuracy for: {question_text}"},
                    {
                        "type": "data",
                        "data": {
                            "subjectArea": subject_area,
                            "questionText": question_text,
                            "correctAnswer": correct_answer,
                            "explanation": explanation,
                            "evidencePassages": [
                                {
                                    "documentId": c.get("documentId"),
                                    "pageNumber": c.get("pageNumber"),
                                    "similarity": c.get("similarity"),
                                    "content": c.get("content"),
                                }
                                for c in evidence_passages
                            ],
                        },
                    },
                ],
            },
        },
    }

    card_url = f"{ext_url}/.well-known/agent.json" if ext_url else "in-process://studyforge-sme-a2a/.well-known/agent.json"
    agent_name = "StudyForge Subject Matter Expert Agent"
    started = time.perf_counter()

    try:
        if ext_url:
            card_res = requests.get(card_url, headers={"Accept": "application/json"}, timeout=5)
            card_res.raise_for_status()
            card = card_res.json()
            agent_name = card.get("name", agent_name)
            rpc_endpoint = card.get("url") or f"{ext_url}/a2a"
            rpc_res = requests.post(rpc_endpoint, json=rpc_payload, timeout=30)
            latency_ms = int((time.perf_counter() - started) * 1000)
            resp_body = rpc_res.json()
            if not rpc_res.ok or resp_body.get("error"):
                raise RuntimeError(resp_body.get("error", {}).get("message") or f"HTTP {rpc_res.status_code}")
            sme_data = resp_body["result"]["artifacts"][0]["parts"][0]["data"]
            http_status = rpc_res.status_code
        else:
            data_part = rpc_payload["params"]["message"]["parts"][1]["data"]
            sme_data = _run_local_sme_task(data_part)
            latency_ms = int((time.perf_counter() - started) * 1000)
            http_status = 200
            resp_body = {
                "jsonrpc": "2.0",
                "id": rpc_payload["id"],
                "result": {
                    "id": task_id,
                    "status": {"state": "completed"},
                    "artifacts": [{"name": "sme-verification-report", "parts": [{"type": "data", "data": sme_data}]}],
                },
            }

        eng = get_engine()
        with eng.begin() as conn:
            conn.execute(
                text(
                    """INSERT INTO a2a_agent_interactions
                       (id, package_id, question_id, agent_card_url, agent_name, rpc_method,
                        request_payload_json, response_payload_json, http_status, latency_ms,
                        specialist_verdict, created_at)
                       VALUES (:id, :pid, :qid, :curl, :aname, 'tasks/send', :req, :res, :hst, :lat, :verd, :now)"""
                ),
                {
                    "id": interaction_id,
                    "pid": package_id,
                    "qid": question_id,
                    "curl": card_url,
                    "aname": agent_name,
                    "req": json.dumps(rpc_payload),
                    "res": json.dumps(resp_body),
                    "hst": http_status,
                    "lat": latency_ms,
                    "verd": sme_data.get("subjectAssessment", "Clarification Needed"),
                    "now": now,
                },
            )
        return {
            "interactionId": interaction_id,
            "agentName": agent_name,
            "cardUrl": card_url,
            "latencyMs": latency_ms,
            "response": sme_data,
        }
    except Exception as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        eng = get_engine()
        with eng.begin() as conn:
            conn.execute(
                text(
                    """INSERT INTO a2a_agent_interactions
                       (id, package_id, question_id, agent_card_url, agent_name, rpc_method,
                        request_payload_json, response_payload_json, http_status, latency_ms,
                        specialist_verdict, created_at)
                       VALUES (:id, :pid, :qid, :curl, :aname, 'tasks/send', :req, :res, 0, :lat,
                               'A2A Service Unavailable', :now)"""
                ),
                {
                    "id": interaction_id,
                    "pid": package_id,
                    "qid": question_id,
                    "curl": card_url,
                    "aname": agent_name,
                    "req": json.dumps(rpc_payload),
                    "res": json.dumps({"error": str(exc)}),
                    "lat": latency_ms,
                    "now": now,
                },
            )
        raise
