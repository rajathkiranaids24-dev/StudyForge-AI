"""Upload Study Materials & RAG Inspector page."""

from __future__ import annotations

from pathlib import Path
from typing import Any
import pandas as pd
import streamlit as st

from pages import navigate_to
from services.database_service import (
    delete_document,
    get_document_chunks,
    get_document_pages,
    list_documents_for_user,
)
from services.rag_service import (
    INSUFFICIENT_INFO_MESSAGE,
    ingest_uploaded_file,
    reindex_document_embeddings,
    retrieve_relevant_chunks,
)
from utils.config import SAMPLES_DIR, is_gemini_configured
from utils.helpers import format_bytes, format_datetime
from utils.ui import render_page_header


def render(user: dict[str, Any]) -> None:
    render_page_header(
        "Document Ingestion & RAG Indexing",
        "Upload Study Materials",
        "Upload PDF, DOCX, PPTX, or TXT files. Text is extracted page-by-page (with OCR fallback for scanned PDFs), cleaned, chunked, and embedded.",
    )

    sample_clicked = st.button("Load Sample Course (Neural Networks)")
    if sample_clicked:
        sample_path = SAMPLES_DIR / "neural_networks_and_backpropagation.txt"
        if not sample_path.exists():
            st.error("Sample course file was not found in samples/.")
        else:
            with st.spinner("Extracting, chunking & indexing sample lecture notes..."):
                try:
                    res = ingest_uploaded_file(
                        uploaded_by=user["id"],
                        title="CS-410: Neural Networks & Backpropagation Lecture Notes",
                        original_filename=sample_path.name,
                        file_bytes=sample_path.read_bytes(),
                        subject_area="Machine Learning & Deep Learning",
                    )
                    st.session_state["preview_doc_id"] = res["documentId"]
                    st.success(
                        f"Indexed sample course ({res['pageCount']} pages, {res['wordCount']} words, {res['chunkCount']} chunks)."
                    )
                    if res.get("embeddingWarning"):
                        st.warning(res["embeddingWarning"])
                except Exception as exc:
                    st.error(str(exc))

    with st.form("upload_doc_form", clear_on_submit=True):
        uploaded_file = st.file_uploader(
            "Select or drag-and-drop study material (PDF, DOCX, PPTX, TXT · Max 15 MB)",
            type=["pdf", "docx", "pptx", "txt"],
        )
        c1, c2 = st.columns(2)
        with c1:
            doc_title = st.text_input("Document Title (optional)", placeholder="e.g., Computer Networks — OSPF Routing")
        with c2:
            subject_area = st.text_input("Subject Area", value="Computer Science")
        submitted = st.form_submit_button("Upload & Process Document", type="primary")

    if submitted:
        if uploaded_file is None:
            st.error("Please select a PDF, DOCX, PPTX, or TXT file before submitting.")
        else:
            file_bytes = uploaded_file.getvalue()
            if len(file_bytes) == 0:
                st.error("The selected file is empty (0 bytes).")
            else:
                with st.spinner("Extracting text, cleaning pages, chunking & generating embeddings..."):
                    try:
                        res = ingest_uploaded_file(
                            uploaded_by=user["id"],
                            title=doc_title or Path(uploaded_file.name).stem,
                            original_filename=uploaded_file.name,
                            file_bytes=file_bytes,
                            subject_area=subject_area,
                        )
                        st.session_state["preview_doc_id"] = res["documentId"]
                        st.success(
                            f"Uploaded `{uploaded_file.name}` ({format_bytes(len(file_bytes))}) — "
                            f"Extraction: **{res['extractionStatus']}** | "
                            f"{res['pageCount']} pages, {res['wordCount']} words, {res['chunkCount']} chunks."
                        )
                        if res.get("embeddingWarning"):
                            st.warning(res["embeddingWarning"])
                    except Exception as exc:
                        st.error(f"Upload / extraction failed: {exc}")

    st.divider()
    docs = list_documents_for_user(user)
    st.subheader(f"Indexed Course Repository ({len(docs)})")

    if not docs:
        st.info("No documents uploaded yet. Upload a file above or load the sample course material.")
        return

    table_rows = [
        {
            "Title": d["title"],
            "Filename": d["original_filename"],
            "Type": str(d["file_type"]).upper(),
            "Size": format_bytes(d["file_size"]),
            "Upload": d.get("upload_status", "uploaded"),
            "Extraction": d.get("extraction_status", "extracted"),
            "Vector Status": d["status"],
            "Pages": d["page_count"],
            "Words": d["word_count"],
            "Chunks": d["chunk_count"],
            "Uploaded At": format_datetime(d["created_at"]),
        }
        for d in docs
    ]
    st.dataframe(pd.DataFrame(table_rows), use_container_width=True, hide_index=True)

    doc_map = {d["id"]: f"{d['title']} ({d['original_filename']} · {d['status']})" for d in docs}
    default_doc = st.session_state.get("preview_doc_id")
    doc_ids = list(doc_map.keys())
    idx = doc_ids.index(default_doc) if default_doc in doc_ids else 0
    selected_id = st.selectbox(
        "Inspect, Search, or Manage Document",
        options=doc_ids,
        index=idx,
        format_func=lambda x: doc_map[x],
        key="upload_inspect_doc",
    )
    selected_doc = next(d for d in docs if d["id"] == selected_id)

    b1, b2, b3 = st.columns(3)
    with b1:
        if st.button("Generate Notes & Quiz from Document", type="primary", use_container_width=True):
            navigate_to("quiz_generator", doc_id=selected_id)
    with b2:
        if selected_doc["status"] == "embedding_pending":
            if st.button("Re-index Vector Embeddings", use_container_width=True):
                if not is_gemini_configured():
                    st.error("Configure GEMINI_API_KEY in Secrets or Settings before embedding.")
                else:
                    with st.spinner("Generating embeddings..."):
                        try:
                            cnt = reindex_document_embeddings(selected_id)
                            st.success(f"Embedded {cnt} chunks successfully.")
                            st.rerun()
                        except Exception as exc:
                            st.error(str(exc))
    with b3:
        can_delete = user["role"] == "teacher" or selected_doc["uploaded_by"] == user["id"]
        if can_delete and st.button("Remove Document", use_container_width=True):
            delete_document(selected_id)
            st.success("Document removed.")
            st.rerun()

    tab_prev, tab_chunks, tab_rag = st.tabs(["Extracted Text Preview", "Indexed Chunks", "Semantic RAG Search"])

    with tab_prev:
        pages = get_document_pages(selected_id)
        if not pages:
            st.info("No extracted pages stored for this document.")
        else:
            page_nums = [p["page_number"] for p in pages]
            chosen_page = st.selectbox(
                "Select Page / Slide",
                options=page_nums,
                format_func=lambda n: f"Slide {n}" if selected_doc["file_type"] == "pptx" else f"Page {n}",
            )
            page_obj = next(p for p in pages if p["page_number"] == chosen_page)
            st.caption(f"Section: **{page_obj['section_title']}**")
            st.text_area("Extracted Content", value=page_obj["content"], height=280, disabled=True)

    with tab_chunks:
        chunks = get_document_chunks([selected_id])
        if not chunks:
            st.info("No chunks found.")
        else:
            for c in chunks[:30]:
                with st.expander(
                    f"Chunk #{c['chunk_index']} · Page {c['page_number']} · {c['section_title']} (~{c['token_estimate']} tokens)"
                ):
                    st.write(c["content"])

    with tab_rag:
        with st.form("rag_search_form"):
            q = st.text_input("Semantic Query", placeholder="e.g., How does OSPF elect DR and BDR?")
            top_k = st.slider("Top-K Chunks", 1, 10, 4)
            run_search = st.form_submit_button("Run Semantic Search")
        if run_search:
            if not q.strip():
                st.warning("Enter a search query.")
            elif not is_gemini_configured():
                st.error("GEMINI_API_KEY is required for semantic vector search.")
            else:
                with st.spinner("Embedding query & computing cosine similarity..."):
                    try:
                        hits = retrieve_relevant_chunks([selected_id], q.strip(), top_k=top_k)
                        if not hits:
                            st.warning(INSUFFICIENT_INFO_MESSAGE)
                        else:
                            for h in hits:
                                st.markdown(
                                    f"**Chunk #{h['chunkIndex']} · Page {h['pageNumber']} · {h['sectionTitle']}** "
                                    f"— Similarity: `{h['similarity'] * 100:.1f}%`"
                                )
                                st.info(h["content"])
                    except Exception as exc:
                        st.error(str(exc))
