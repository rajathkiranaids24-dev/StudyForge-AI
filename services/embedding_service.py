"""Embedding generation and optional external ChromaDB synchronization."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import requests

from utils.config import embed_with_model_fallback, get_chroma_url


def generate_embeddings(texts: list[str]) -> list[list[float]]:
    if not texts:
        return []
    max_workers = min(6, len(texts))
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        vectors = list(pool.map(embed_with_model_fallback, texts))
    return vectors


def sync_to_chroma_if_configured(document_id: str, chunks: list[dict[str, Any]]) -> bool:
    chroma_url = get_chroma_url()
    if not chroma_url or not chunks or not chunks[0].get("embedding"):
        return False

    prefixes = [
        f"{chroma_url}/api/v2/tenants/default_tenant/databases/default_database",
        f"{chroma_url}/api/v1",
    ]
    for api_base in prefixes:
        try:
            col_res = requests.post(
                f"{api_base}/collections",
                json={"name": "studyforge_chunks", "get_or_create": True},
                timeout=5,
            )
            if not col_res.ok:
                continue
            col_id = col_res.json().get("id")
            if not col_id:
                continue

            add_res = requests.post(
                f"{api_base}/collections/{col_id}/add",
                json={
                    "ids": [c["id"] for c in chunks],
                    "embeddings": [c["embedding"] for c in chunks],
                    "documents": [c["content"] for c in chunks],
                    "metadatas": [
                        {
                            "document_id": document_id,
                            "chunk_id": c["id"],
                            "page_number": c["page_number"],
                            "section_title": c["section_title"],
                            "chunk_index": c["chunk_index"],
                        }
                        for c in chunks
                    ],
                },
                timeout=10,
            )
            if add_res.ok:
                return True
        except Exception:
            continue
    return False
