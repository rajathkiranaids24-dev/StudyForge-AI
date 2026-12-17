"""RAG indexing and semantic retrieval pipeline for StudyForge AI."""

from __future__ import annotations

import json
import re
import uuid
from pathlib import Path
from typing import Any

import numpy as np

from services.database_service import (
    create_document_record,
    get_document_chunks,
    save_document_pages_and_chunks,
    update_chunk_embeddings,
)
from services.document_processor import chunk_pages, extract_document_pages
from services.embedding_service import generate_embeddings, sync_to_chroma_if_configured
from utils.config import UPLOADS_DIR, is_gemini_configured
from utils.helpers import resolve_safe_upload_path

INSUFFICIENT_INFO_MESSAGE = (
    "Insufficient information in the uploaded study material to generate a reliable answer."
)


def ingest_uploaded_file(
    *,
    uploaded_by: str,
    title: str,
    original_filename: str,
    file_bytes: bytes,
    subject_area: str = "Computer Science",
) -> dict[str, Any]:
    """Validate, store securely, extract pages, chunk, embed, and persist document."""
    ext = Path(original_filename).suffix.lower().lstrip(".")
    if ext not in {"pdf", "docx", "pptx", "txt"}:
        raise ValueError("Unsupported file format. Please upload PDF, DOCX, PPTX, or TXT files.")
    if not file_bytes:
        raise ValueError("The uploaded file is empty (0 bytes).")
    if len(file_bytes) > 15 * 1024 * 1024:
        raise ValueError("File exceeds the 15 MB maximum upload limit.")

    pages, extraction_method = extract_document_pages(file_bytes, ext)
    full_text = "\n\n".join(p["text"] for p in pages)
    word_count = len(full_text.split())
    if word_count < 10:
        raise ValueError(
            "Uploaded document does not contain enough extractable text (minimum 10 words required)."
        )

    raw_chunks = chunk_pages(pages)
    extraction_status = "ocr_extracted" if extraction_method == "ocr" else "extracted"

    embeddings: list[list[float]] = [[] for _ in raw_chunks]
    indexing_status = "indexed"
    embedding_warning: str | None = None

    if is_gemini_configured():
        embeddings = generate_embeddings([c["content"] for c in raw_chunks])
    else:
        indexing_status = "embedding_pending"
        embedding_warning = (
            "Text was extracted and saved, but GEMINI_API_KEY is not configured so vector "
            "embeddings were not generated yet. Add GEMINI_API_KEY in Secrets or Settings and click Re-index."
        )

    doc_id = str(uuid.uuid4())
    stored_filename = f"{uuid.uuid4()}.{ext}"
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    safe_path = resolve_safe_upload_path(stored_filename, UPLOADS_DIR)
    safe_path.write_bytes(file_bytes)

    stored_chunks = [
        {
            "id": str(uuid.uuid4()),
            **c,
            "embedding": embeddings[idx] if idx < len(embeddings) else [],
        }
        for idx, c in enumerate(raw_chunks)
    ]

    synced_chroma = sync_to_chroma_if_configured(doc_id, stored_chunks)
    vector_store = (
        "pending-api-key"
        if indexing_status == "embedding_pending"
        else ("chromadb+db" if synced_chroma else "db-cosine-vector-index")
    )

    create_document_record(
        doc_id=doc_id,
        uploaded_by=uploaded_by,
        title=title.strip() or Path(original_filename).stem,
        original_filename=original_filename,
        stored_filename=stored_filename,
        file_type=ext,
        file_size=len(file_bytes),
        subject_area=subject_area.strip() or "General",
    )
    save_document_pages_and_chunks(
        document_id=doc_id,
        pages=pages,
        chunks=stored_chunks,
        word_count=word_count,
        extraction_status=extraction_status,
        indexing_status=indexing_status,
        vector_store=vector_store,
        full_text=full_text,
    )

    return {
        "documentId": doc_id,
        "pageCount": len(pages),
        "wordCount": word_count,
        "chunkCount": len(stored_chunks),
        "extractionMethod": extraction_method,
        "extractionStatus": extraction_status,
        "indexingStatus": indexing_status,
        "embeddingWarning": embedding_warning,
        "vectorStore": vector_store,
        "pages": pages,
    }


def _cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    va = np.asarray(a, dtype=np.float32)
    vb = np.asarray(b, dtype=np.float32)
    denom = float(np.linalg.norm(va) * np.linalg.norm(vb))
    if denom == 0.0:
        return 0.0
    return float(np.dot(va, vb) / denom)


def _load_chunks_with_embeddings(document_ids: list[str] | str) -> list[dict[str, Any]]:
    rows = get_document_chunks(document_ids)
    if not rows:
        return []

    parsed: list[dict[str, Any]] = []
    missing: list[dict[str, Any]] = []
    for row in rows:
        emb = json.loads(row["embedding_json"]) if row.get("embedding_json") else []
        item = {**row, "emb": emb}
        parsed.append(item)
        if not isinstance(emb, list) or len(emb) == 0:
            missing.append(item)

    if missing:
        new_vecs = generate_embeddings([m["content"] for m in missing])
        updates: list[tuple[str, list[float]]] = []
        for m, vec in zip(missing, new_vecs):
            m["emb"] = vec
            updates.append((m["id"], vec))
        ids = [document_ids] if isinstance(document_ids, str) else list(document_ids)
        synced = sync_to_chroma_if_configured(
            ids[0],
            [
                {
                    "id": r["id"],
                    "page_number": r["page_number"],
                    "section_title": r["section_title"],
                    "chunk_index": r["chunk_index"],
                    "content": r["content"],
                    "embedding": r["emb"],
                }
                for r in parsed
            ],
        )
        update_chunk_embeddings(updates, ids, "chromadb+db" if synced else "db-cosine-vector-index")

    return parsed


def reindex_document_embeddings(document_id: str) -> int:
    rows = _load_chunks_with_embeddings([document_id])
    if not rows:
        raise ValueError("No extracted chunks exist for this document.")
    synced = sync_to_chroma_if_configured(
        document_id,
        [
            {
                "id": r["id"],
                "page_number": r["page_number"],
                "section_title": r["section_title"],
                "chunk_index": r["chunk_index"],
                "content": r["content"],
                "embedding": r["emb"],
            }
            for r in rows
        ],
    )
    update_chunk_embeddings([], [document_id], "chromadb+db" if synced else "db-cosine-vector-index")
    return len(rows)


def retrieve_relevant_chunks(
    document_ids: list[str] | str,
    query: str,
    top_k: int = 5,
) -> list[dict[str, Any]]:
    rows = _load_chunks_with_embeddings(document_ids)
    if not rows:
        return []
    q_vec = generate_embeddings([query])[0]
    scored = []
    for row in rows:
        sim = _cosine_similarity(q_vec, row["emb"])
        scored.append(
            {
                "id": row["id"],
                "documentId": row["document_id"],
                "documentTitle": row["document_title"],
                "originalFilename": row["original_filename"],
                "chunkIndex": row["chunk_index"],
                "pageNumber": row["page_number"],
                "sectionTitle": row["section_title"] or f"Page {row['page_number']}",
                "content": row["content"],
                "similarity": round(sim, 4),
            }
        )
    scored.sort(key=lambda x: x["similarity"], reverse=True)
    return scored[: min(top_k, len(scored))]


def retrieve_chunks_for_queries(
    document_ids: list[str] | str,
    queries: list[str],
    top_k: int = 4,
) -> list[list[dict[str, Any]]]:
    if not queries:
        return []
    rows = _load_chunks_with_embeddings(document_ids)
    if not rows:
        return [[] for _ in queries]

    q_vecs = generate_embeddings(queries)
    batches: list[list[dict[str, Any]]] = []
    for q_vec in q_vecs:
        scored = [
            {
                "id": row["id"],
                "documentId": row["document_id"],
                "documentTitle": row["document_title"],
                "originalFilename": row["original_filename"],
                "chunkIndex": row["chunk_index"],
                "pageNumber": row["page_number"],
                "sectionTitle": row["section_title"] or f"Page {row['page_number']}",
                "content": row["content"],
                "similarity": round(_cosine_similarity(q_vec, row["emb"]), 4),
            }
            for row in rows
        ]
        scored.sort(key=lambda x: x["similarity"], reverse=True)
        batches.append(scored[: min(top_k, len(scored))])
    return batches


def get_all_document_chunks_formatted(document_ids: list[str] | str) -> list[dict[str, Any]]:
    rows = get_document_chunks(document_ids)
    return [
        {
            "id": row["id"],
            "documentId": row["document_id"],
            "documentTitle": row["document_title"],
            "originalFilename": row["original_filename"],
            "chunkIndex": row["chunk_index"],
            "pageNumber": row["page_number"],
            "sectionTitle": row["section_title"] or f"Page {row['page_number']}",
            "content": row["content"],
            "similarity": 1.0,
        }
        for row in rows
    ]


def _keyword_overlap_score(query: str, text: str) -> float:
    tokens = [w for w in re.split(r"[^a-z0-9_+-]+", query.lower()) if len(w) >= 3]
    if not tokens:
        return 0.0
    lower = text.lower()
    hits = sum(1 for t in tokens if t in lower)
    return hits / len(tokens)


def has_relevant_evidence_for_topic(chunks: list[dict[str, Any]], topic_query: str) -> bool:
    if not chunks:
        return False
    top_sim = float(chunks[0].get("similarity", 0.0))
    max_lex = max(
        _keyword_overlap_score(topic_query, f"{c.get('sectionTitle', '')} {c.get('content', '')}")
        for c in chunks
    )
    if top_sim < 0.30:
        return False
    if top_sim < 0.42 and max_lex == 0.0:
        return False
    return True
