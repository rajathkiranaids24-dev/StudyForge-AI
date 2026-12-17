import React, { useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Eye,
  FileText,
  FolderUp,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiFetch, formatBytes, formatDateTime } from '../lib/api';
import type { DocumentChunk, UploadedDocument } from '../types';

interface UploadMaterialsPageProps {
  token: string;
  documents: UploadedDocument[];
  onDocumentsChanged: () => Promise<void>;
  onStartGenerationForDoc: (documentId: string) => void;
}

interface PreviewPage {
  pageNumber: number;
  sectionTitle: string;
  chunkIds?: string[];
  text?: string;
  excerpt?: string;
  charCount?: number;
}

const ALLOWED_EXTENSIONS = ['pdf', 'docx', 'pptx', 'txt'];
const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

function validateFileClient(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (!ALLOWED_EXTENSIONS.includes(ext)) {
    return `Unsupported file type ".${ext || 'unknown'}". Please upload a PDF, DOCX, PPTX, or TXT file.`;
  }
  if (file.size === 0) {
    return 'The selected file is empty (0 bytes).';
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return `File exceeds the 15 MB maximum limit (${formatBytes(file.size)}).`;
  }
  return null;
}

export function UploadMaterialsPage({
  token,
  documents,
  onDocumentsChanged,
  onStartGenerationForDoc,
}: UploadMaterialsPageProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [title, setTitle] = useState('');
  const [subjectArea, setSubjectArea] = useState('Computer Science & AI');

  // Upload progress state
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadStage, setUploadStage] = useState<string>('');
  const [loadingSample, setLoadingSample] = useState(false);
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warningMsg, setWarningMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Extracted Document Preview state (shown automatically after upload or on clicking Preview)
  const [previewDoc, setPreviewDoc] = useState<UploadedDocument | null>(null);
  const [previewPages, setPreviewPages] = useState<PreviewPage[]>([]);
  const [activePreviewPage, setActivePreviewPage] = useState<number>(1);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // RAG Chunk Inspector & Semantic Search state
  const [inspectedDoc, setInspectedDoc] = useState<UploadedDocument | null>(null);
  const [chunks, setChunks] = useState<DocumentChunk[]>([]);
  const [loadingChunks, setLoadingChunks] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<DocumentChunk[] | null>(null);
  const [searching, setSearching] = useState(false);

  function selectFile(file: File | null) {
    setError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationErr = validateFileClient(file);
    if (validationErr) {
      setError(validationErr);
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
    setTitle(file.name.replace(/\.[^/.]+$/, ''));
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files?.[0] || null;
    if (droppedFile) {
      selectFile(droppedFile);
    }
  }

  function uploadFileWithProgress(formData: FormData): Promise<{
    document: UploadedDocument;
    warning?: string;
    indexing: {
      pageCount: number;
      chunkCount: number;
      wordCount: number;
      extractionMethod?: string;
      extractionStatus?: string;
      indexingStatus?: string;
      vectorStore: string;
      previewPages?: PreviewPage[];
    };
  }> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/documents/upload', true);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable) {
          const pct = Math.min(60, Math.round((evt.loaded / evt.total) * 60));
          setUploadPercent(pct);
          setUploadStage('Uploading file to server...');
        }
      };

      xhr.upload.onload = () => {
        setUploadPercent(70);
        setUploadStage('Extracting text, cleaning pages, chunking & generating Gemini embeddings...');
      };

      xhr.onload = () => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          // keep empty
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          setUploadPercent(100);
          setUploadStage('Indexed and ready for multi-agent RAG generation');
          resolve(parsed);
        } else {
          reject(new Error(parsed?.error || `Upload failed with HTTP ${xhr.status}`));
        }
      };

      xhr.onerror = () => {
        reject(new Error('Network error while uploading file. Please try again.'));
      };

      xhr.send(formData);
    });
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile) {
      setError('Please select or drop a PDF, DOCX, PPTX, or TXT file first.');
      return;
    }
    const validationErr = validateFileClient(selectedFile);
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setError(null);
    setWarningMsg(null);
    setSuccessMsg(null);
    setUploading(true);
    setUploadPercent(5);
    setUploadStage('Preparing secure upload...');

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('title', title.trim() || selectedFile.name.replace(/\.[^/.]+$/, ''));
      formData.append('subjectArea', subjectArea.trim() || 'General');

      const data = await uploadFileWithProgress(formData);

      setSuccessMsg(
        `Uploaded "${data.document.original_filename}" (${data.document.file_type.toUpperCase()}, ${formatBytes(data.document.file_size)}) · Extraction: ${data.indexing.extractionStatus || 'extracted'} (${data.indexing.pageCount} pages, ${data.indexing.wordCount.toLocaleString()} words, ${data.indexing.chunkCount} chunks).`
      );
      if (data.warning) {
        setWarningMsg(data.warning);
      }
      setSelectedFile(null);
      setTitle('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      await onDocumentsChanged();

      if (data.indexing.previewPages && data.indexing.previewPages.length > 0) {
        setPreviewDoc(data.document);
        setPreviewPages(data.indexing.previewPages);
        setActivePreviewPage(data.indexing.previewPages[0].pageNumber);
      } else {
        await handleOpenPreview(data.document);
      }
    } catch (err: any) {
      setError(err?.message || 'Document upload and extraction failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handleReindex(docId: string) {
    setError(null);
    setWarningMsg(null);
    setReindexingId(docId);
    try {
      const data = await apiFetch<{ document: UploadedDocument; chunkCount: number }>(
        `/api/documents/${docId}/reindex`,
        { method: 'POST', token }
      );
      setSuccessMsg(
        `Generated vector embeddings for "${data.document.title}" (${data.chunkCount} chunks indexed).`
      );
      await onDocumentsChanged();
    } catch (err: any) {
      setError(err?.message || 'Re-indexing failed.');
    } finally {
      setReindexingId(null);
    }
  }

  async function handleLoadSample() {
    setError(null);
    setSuccessMsg(null);
    setLoadingSample(true);
    try {
      const data = await apiFetch<{
        document: UploadedDocument;
        indexing: {
          pageCount: number;
          chunkCount: number;
          wordCount: number;
          previewPages?: PreviewPage[];
        };
      }>('/api/documents/load-sample', {
        method: 'POST',
        token,
      });
      setSuccessMsg(
        `Loaded & indexed sample course material "${data.document.title}" (${data.indexing.pageCount} pages, ${data.indexing.chunkCount} embedded chunks).`
      );
      await onDocumentsChanged();
      if (data.indexing.previewPages && data.indexing.previewPages.length > 0) {
        setPreviewDoc(data.document);
        setPreviewPages(data.indexing.previewPages);
        setActivePreviewPage(data.indexing.previewPages[0].pageNumber);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not load sample course material.');
    } finally {
      setLoadingSample(false);
    }
  }

  async function handleOpenPreview(doc: UploadedDocument) {
    setPreviewDoc(doc);
    setLoadingPreview(true);
    setError(null);
    try {
      const data = await apiFetch<{ document: UploadedDocument; pages: PreviewPage[] }>(
        `/api/documents/${doc.id}/preview`,
        { token }
      );
      setPreviewPages(data.pages);
      setActivePreviewPage(data.pages[0]?.pageNumber ?? 1);
    } catch (err: any) {
      setError(err?.message || 'Failed to load extracted document preview.');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleDelete(docId: string) {
    setError(null);
    try {
      await apiFetch(`/api/documents/${docId}`, { method: 'DELETE', token });
      if (inspectedDoc?.id === docId) {
        setInspectedDoc(null);
        setChunks([]);
        setSearchResults(null);
      }
      if (previewDoc?.id === docId) {
        setPreviewDoc(null);
        setPreviewPages([]);
      }
      await onDocumentsChanged();
    } catch (err: any) {
      setError(err?.message || 'Delete failed.');
    }
  }

  async function handleInspectChunks(doc: UploadedDocument) {
    setInspectedDoc(doc);
    setSearchResults(null);
    setSearchQuery('');
    setLoadingChunks(true);
    try {
      const data = await apiFetch<{ chunks: DocumentChunk[] }>(`/api/documents/${doc.id}/chunks`, {
        token,
      });
      setChunks(data.chunks);
    } catch (err: any) {
      setError(err?.message || 'Failed to load chunks.');
    } finally {
      setLoadingChunks(false);
    }
  }

  async function handleSemanticSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!inspectedDoc || !searchQuery.trim()) return;
    setSearching(true);
    setError(null);
    try {
      const data = await apiFetch<{ results: DocumentChunk[] }>(
        `/api/documents/${inspectedDoc.id}/search`,
        {
          method: 'POST',
          token,
          body: { query: searchQuery.trim(), topK: 4 },
        }
      );
      setSearchResults(data.results);
    } catch (err: any) {
      setError(err?.message || 'Semantic search failed.');
    } finally {
      setSearching(false);
    }
  }

  const currentPreviewPageObj =
    previewPages.find((p) => p.pageNumber === activePreviewPage) || previewPages[0] || null;

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Upload &amp; Index Course Materials
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Drag and drop or select PDF, DOCX, PPTX, or TXT files. Text is extracted page-by-page,
            cleaned, chunked with section metadata, and embedded for RAG retrieval.
          </p>
        </div>

        <button
          type="button"
          onClick={handleLoadSample}
          disabled={loadingSample || uploading}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-violet-800 bg-violet-50 hover:bg-violet-100 border border-violet-200 rounded-lg transition-colors whitespace-nowrap disabled:opacity-60"
        >
          <BookOpen className="w-4 h-4" />
          {loadingSample ? 'Indexing Sample Course...' : 'Load Sample Course Material'}
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-start justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-500 hover:text-red-800 shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {warningMsg && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 flex items-start justify-between gap-3">
          <span>{warningMsg}</span>
          <button
            type="button"
            onClick={() => setWarningMsg(null)}
            className="text-amber-600 hover:text-amber-900 shrink-0"
            aria-label="Dismiss warning"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-600 hover:text-emerald-900 shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Drag-and-Drop + Upload Form */}
      <form
        onSubmit={handleUpload}
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
      >
        <div
          onDragEnter={handleDragOver}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => !uploading && fileInputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
            isDragging
              ? 'border-blue-600 bg-blue-50/70'
              : selectedFile
                ? 'border-emerald-400 bg-emerald-50/30'
                : 'border-slate-300 hover:border-blue-500 bg-slate-50/60'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.pptx,.txt"
            onChange={(e) => selectFile(e.target.files?.[0] || null)}
            className="hidden"
          />

          <div className="flex flex-col items-center justify-center gap-2">
            {selectedFile ? (
              <FileText className="w-8 h-8 text-emerald-600" />
            ) : (
              <FolderUp className={`w-8 h-8 ${isDragging ? 'text-blue-600' : 'text-slate-400'}`} />
            )}

            {selectedFile ? (
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900">{selectedFile.name}</div>
                <div className="text-xs text-slate-600 font-mono tabular-nums">
                  {selectedFile.name.split('.').pop()?.toUpperCase()} · {formatBytes(selectedFile.size)} · Ready to upload and extract
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    selectFile(null);
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  className="text-xs font-medium text-red-600 hover:underline mt-1"
                >
                  Choose a different file
                </button>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-800">
                  {isDragging
                    ? 'Drop your course material here'
                    : 'Drag and drop a course document here, or click to browse'}
                </div>
                <div className="text-xs text-slate-500">
                  Supported formats: PDF, DOCX, PPTX, TXT · Maximum size 15 MB
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="grid sm:grid-cols-12 gap-4 items-end">
          <div className="sm:col-span-5">
            <label htmlFor="docTitle" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Document Title
            </label>
            <input
              id="docTitle"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Week 4: Neural Networks & Backpropagation"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="sm:col-span-4">
            <label htmlFor="subjectArea" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Subject Area
            </label>
            <input
              id="subjectArea"
              type="text"
              value={subjectArea}
              onChange={(e) => setSubjectArea(e.target.value)}
              placeholder="Machine Learning"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={uploading || !selectedFile}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              {uploading ? 'Processing...' : 'Upload Study Material'}
            </button>
          </div>
        </div>

        {/* Upload & RAG Indexing Progress Bar */}
        {uploading && (
          <div className="pt-2 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-blue-700">{uploadStage}</span>
              <span className="font-mono text-slate-600 tabular-nums">{uploadPercent}%</span>
            </div>
            <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-300"
                style={{ width: `${uploadPercent}%` }}
              />
            </div>
          </div>
        )}
      </form>

      {/* Extracted Document Preview Panel (shown after upload or when clicking Preview) */}
      {previewDoc && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <div className="text-xs font-mono text-slate-500">
                Document Preview · ID: {previewDoc.id} · {previewDoc.file_type.toUpperCase()} ·{' '}
                {formatBytes(previewDoc.file_size)} · {previewDoc.page_count} pages ·{' '}
                {previewDoc.chunk_count} RAG chunks
              </div>
              <h3 className="mt-1 font-display text-lg font-bold text-slate-900">
                {previewDoc.title}
              </h3>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                onClick={() => onStartGenerationForDoc(previewDoc.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Generate Notes &amp; Quiz
              </button>
              <button
                onClick={() => {
                  setPreviewDoc(null);
                  setPreviewPages([]);
                }}
                className="text-xs font-medium text-slate-500 hover:text-slate-900"
              >
                Close Preview
              </button>
            </div>
          </div>

          {loadingPreview ? (
            <div className="text-sm text-slate-500 py-4">Loading extracted pages...</div>
          ) : previewPages.length === 0 ? (
            <div className="text-sm text-slate-500 py-4">No extracted pages available.</div>
          ) : (
            <div className="space-y-4">
              {/* Page Selector Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                {previewPages.map((p) => (
                  <button
                    key={p.pageNumber}
                    type="button"
                    onClick={() => setActivePreviewPage(p.pageNumber)}
                    className={`px-3 py-1.5 text-xs font-mono rounded-lg border transition-colors ${
                      activePreviewPage === p.pageNumber
                        ? 'border-blue-600 bg-blue-50 text-blue-800 font-semibold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {previewDoc.file_type === 'pptx' ? `Slide ${p.pageNumber}` : `Page ${p.pageNumber}`}
                  </button>
                ))}
              </div>

              {currentPreviewPageObj && (
                <div className="p-5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-slate-800">
                      {previewDoc.file_type === 'pptx'
                        ? `Slide ${currentPreviewPageObj.pageNumber}`
                        : `Page ${currentPreviewPageObj.pageNumber}`}{' '}
                      · Section: {currentPreviewPageObj.sectionTitle}
                    </span>
                    {currentPreviewPageObj.chunkIds && (
                      <span className="font-mono tabular-nums">
                        {currentPreviewPageObj.chunkIds.length} chunk
                        {currentPreviewPageObj.chunkIds.length !== 1 ? 's' : ''} indexed
                      </span>
                    )}
                  </div>
                  <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap max-h-80 overflow-y-auto pr-2">
                    {currentPreviewPageObj.text || currentPreviewPageObj.excerpt}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Indexed Documents Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Indexed Course Repository ({documents.length})
          </h3>
          <span className="text-xs text-slate-500">Vector Store: SQLite / ChromaDB · Isolated by Document ID</span>
        </div>

        {documents.length === 0 ? (
          <div className="p-10 text-center">
            <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <div className="text-sm font-semibold text-slate-800">No documents uploaded yet</div>
            <p className="text-xs text-slate-500 mt-1">
              Drop a PDF, DOCX, PPTX, or TXT course document above, or load the bundled sample
              lecture notes.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Document</th>
                  <th className="py-3 px-4">Upload / Extraction</th>
                  <th className="py-3 px-4 text-right">Pages</th>
                  <th className="py-3 px-4 text-right">Words</th>
                  <th className="py-3 px-4 text-right">Chunks</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {documents.map((doc) => (
                  <tr key={doc.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="font-medium text-slate-900">{doc.title}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {doc.original_filename} · {doc.file_type.toUpperCase()} ·{' '}
                        {formatBytes(doc.file_size)} · {doc.subject_area} ·{' '}
                        {formatDateTime(doc.created_at)}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      <div
                        className={`font-semibold capitalize ${
                          doc.status === 'indexed' ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {doc.upload_status || 'uploaded'} · {doc.status.replace('_', ' ')}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Extraction: {doc.extraction_status || 'extracted'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums">
                      {doc.page_count}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums">
                      {doc.word_count.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums">
                      {doc.chunk_count}
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center gap-3 text-xs font-medium">
                        {doc.status === 'embedding_pending' && (
                          <button
                            onClick={() => handleReindex(doc.id)}
                            disabled={reindexingId === doc.id}
                            className="text-amber-700 hover:text-amber-900 font-semibold whitespace-nowrap"
                          >
                            {reindexingId === doc.id ? 'Indexing...' : 'Re-index'}
                          </button>
                        )}
                        <button
                          onClick={() => handleOpenPreview(doc)}
                          className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-600 whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Preview
                        </button>
                        <button
                          onClick={() => handleInspectChunks(doc)}
                          className="text-slate-600 hover:text-blue-600 whitespace-nowrap"
                        >
                          RAG Search
                        </button>
                        <button
                          onClick={() => onStartGenerationForDoc(doc.id)}
                          className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 font-semibold whitespace-nowrap"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          Generate
                        </button>
                        <button
                          onClick={() => handleDelete(doc.id)}
                          className="text-slate-400 hover:text-red-600"
                          aria-label={`Delete ${doc.title}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* RAG Chunk Inspector & Semantic Search Tester */}
      {inspectedDoc && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                RAG Vector Store Inspector — {inspectedDoc.title}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Document ID: {inspectedDoc.id} · Store: {inspectedDoc.vector_store} ·{' '}
                {inspectedDoc.chunk_count} chunks · Scoped strictly to this document.
              </p>
            </div>
            <button
              onClick={() => {
                setInspectedDoc(null);
                setSearchResults(null);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Close Inspector
            </button>
          </div>

          <form onSubmit={handleSemanticSearch} className="flex gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Query this document semantically (e.g., How does backpropagation compute gradients?)"
                className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <button
              type="submit"
              disabled={searching || !searchQuery.trim()}
              className="px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              {searching ? 'Searching...' : 'Test RAG Retrieval'}
            </button>
          </form>

          {searchResults ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Top {searchResults.length} semantically retrieved passages</span>
                <button
                  onClick={() => setSearchResults(null)}
                  className="text-blue-600 hover:underline"
                >
                  Show all indexed chunks
                </button>
              </div>
              {searchResults.map((chunk) => (
                <div
                  key={chunk.id}
                  className="p-4 rounded-lg border border-blue-200 bg-blue-50/30 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-600">
                    <span>
                      Chunk #{chunk.chunk_index} ({chunk.id.slice(0, 8)}) · Page {chunk.page_number}{' '}
                      · {chunk.sectionTitle || chunk.section_title || 'General'}
                    </span>
                    <span className="font-semibold text-blue-700 tabular-nums">
                      Similarity: {((chunk.similarity ?? 0) * 100).toFixed(1)}%
                    </span>
                  </div>
                  <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
                    {chunk.content}
                  </p>
                </div>
              ))}
            </div>
          ) : loadingChunks ? (
            <div className="text-sm text-slate-500 py-6">Loading indexed chunks...</div>
          ) : (
            <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
              {chunks.map((chunk) => (
                <div key={chunk.id} className="p-4 rounded-lg border border-slate-200 bg-slate-50/50">
                  <div className="text-xs font-mono text-slate-500 mb-1.5 tabular-nums">
                    Chunk #{chunk.chunk_index} ({chunk.id.slice(0, 8)}) · Page {chunk.page_number} ·{' '}
                    Section: {chunk.section_title || 'General'} · ~{chunk.token_estimate} tokens
                  </div>
                  <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
                    {chunk.content}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
