"""Agent 1: Content Analyst — RAG-grounded structured study notes generator."""

from __future__ import annotations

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


class NoteSection(BaseModel):
    title: str
    subtopics: list[str]
    summary: str
    detailedNotes: str
    sourcePages: list[int]


class ChapterSummary(BaseModel):
    chapter: str
    summary: str
    pageNumbers: list[int]


class DefinitionItem(BaseModel):
    term: str
    definition: str
    pageNumber: int


class ConceptFormulaItem(BaseModel):
    name: str
    explanation: str
    formulaOrRule: str
    pageNumber: int


class ExampleItem(BaseModel):
    title: str
    example: str
    pageNumber: int


class ComparisonItem(BaseModel):
    title: str
    itemA: str
    itemB: str
    differences: list[str]
    pageNumber: int


class TableItem(BaseModel):
    title: str
    headers: list[str]
    rows: list[list[str]]
    pageNumber: int


class ExamTopicItem(BaseModel):
    topic: str
    rationale: str
    priority: str
    pageNumbers: list[int]


class SourceRefItem(BaseModel):
    documentId: str
    pageNumber: int
    excerpt: str


class ContentAnalystSchema(BaseModel):
    insufficientInformation: bool
    overview: str
    summary: str
    sections: list[NoteSection]
    chapterSummaries: list[ChapterSummary]
    definitions: list[DefinitionItem]
    keyConcepts: list[ConceptFormulaItem]
    examples: list[ExampleItem]
    comparisons: list[ComparisonItem]
    tables: list[TableItem]
    revisionNotes: list[str]
    examTopics: list[ExamTopicItem]
    sourceReferences: list[SourceRefItem]


def run_content_analyst_agent(
    *,
    document_id: str,
    document_ids: list[str] | None = None,
    document_title: str,
    subject_area: str,
    focus_topics: list[str] | None = None,
) -> dict[str, Any]:
    """Retrieve RAG chunks and synthesize structured, cited study notes."""
    get_gemini_client()
    target_ids = document_ids if document_ids else [document_id]
    topics = [t.strip() for t in (focus_topics or []) if t.strip()]

    if topics:
        topic_str = ", ".join(topics)
        query = f"{subject_area}: {topic_str}"
        top_retrieved = retrieve_relevant_chunks(target_ids, query, top_k=14)
        if not has_relevant_evidence_for_topic(top_retrieved, topic_str):
            raise ValueError(INSUFFICIENT_INFO_MESSAGE)
        chunks = sorted(top_retrieved, key=lambda c: c["chunkIndex"])
    else:
        all_chunks = get_all_document_chunks_formatted(target_ids)
        if len(all_chunks) <= 18:
            chunks = all_chunks
        else:
            top_retrieved = retrieve_relevant_chunks(
                target_ids,
                f"Core concepts, definitions, formulas, examples, comparisons, and chapter summaries of {document_title}",
                top_k=18,
            )
            chunks = sorted(top_retrieved, key=lambda c: c["chunkIndex"])

    if not chunks:
        raise ValueError(INSUFFICIENT_INFO_MESSAGE)

    context_block = "\n\n".join(
        f"--- [Document: {c.get('documentTitle') or document_title} | Document ID: {c['documentId']} "
        f"| Chunk ID: {c['id']} | Chunk #{c['chunkIndex']} | Page {c['pageNumber']} | Section: {c['sectionTitle']}] ---\n{c['content']}"
        for c in chunks
    )

    focus_directive = (
        f"Focus ONLY on these selected topics/chapters: {', '.join(topics)}. "
        'If the retrieved passages do NOT cover these requested topics, set "insufficientInformation": true.'
        if topics
        else "Cover all major topics present in the uploaded course material."
    )

    prompt = (
        f'Course Document: "{document_title}" (Document ID: {document_id})\n'
        f"Subject Area: {subject_area}\n"
        f"{focus_directive}\n\n"
        f"Retrieved Course Material Context:\n{context_block}\n\n"
        "Produce comprehensive, exam-ready study notes grounded STRICTLY in the passages above.\n"
        "Requirements:\n"
        "1. Include topic introduction (overview), detailed explanations, important points (subtopics), definitions, "
        "key concepts, formulas/rules (where present), worked examples (where present), comparisons, helpful tables, "
        "short revision bullet notes, high-priority exam points, and a concise final summary.\n"
        "2. Cite exact page numbers from the headers for every item.\n"
        "3. NEVER invent definitions, formulas, examples, or facts outside the retrieved passages."
    )

    response = generate_with_model_fallback(
        contents=prompt,
        config=genai_types.GenerateContentConfig(
            system_instruction=(
                "You are Agent 1 (Content Analyst) in StudyForge AI. Extract structured study notes exclusively "
                "from retrieved course chunks. Preserve exact technical meaning and cite page numbers. "
                "If retrieved passages do not address the requested topic, set insufficientInformation to true."
            ),
            response_mime_type="application/json",
            response_schema=ContentAnalystSchema,
        ),
    )

    parsed = extract_json(response.text, "Agent 1: Content Analyst")
    if parsed.get("insufficientInformation"):
        raise ValueError(INSUFFICIENT_INFO_MESSAGE)

    for ref in parsed.get("sourceReferences") or []:
        if not ref.get("documentId"):
            ref["documentId"] = document_id
    parsed.setdefault("examples", [])
    parsed.setdefault("comparisons", [])
    parsed.setdefault("tables", [])
    parsed.setdefault("revisionNotes", [])
    parsed["summary"] = parsed.get("summary") or parsed.get("overview", "")
    return parsed
