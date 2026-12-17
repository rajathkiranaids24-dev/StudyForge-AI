import React, { useEffect, useState } from 'react';
import { ArrowRight, FolderUp, Network, Workflow } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UploadedDocument } from '../types';

interface GenerationSettingsPageProps {
  token: string;
  documents: UploadedDocument[];
  initialDocumentId?: string | null;
  onGoToUpload: () => void;
  onWorkflowStarted: (packageId: string) => void;
}

const QUESTION_TYPE_OPTIONS = [
  { id: 'mcq', label: 'Multiple Choice (MCQ)' },
  { id: 'true_false', label: 'True / False' },
  { id: 'fill_blank', label: 'Fill in the Blanks' },
  { id: 'short_answer', label: 'Short Answer' },
] as const;

const QUESTION_COUNT_PRESETS = [5, 10, 15, 20] as const;

export function GenerationSettingsPage({
  token,
  documents,
  initialDocumentId,
  onGoToUpload,
  onWorkflowStarted,
}: GenerationSettingsPageProps) {
  const [documentId, setDocumentId] = useState(
    initialDocumentId || documents[0]?.id || ''
  );
  const [extraDocumentIds, setExtraDocumentIds] = useState<string[]>([]);
  const [availableTopics, setAvailableTopics] = useState<
    Array<{ section_title: string; first_page: number }>
  >([]);
  const [title, setTitle] = useState('');
  const [subjectArea, setSubjectArea] = useState('');
  const [focusTopics, setFocusTopics] = useState('');
  const [difficulty, setDifficulty] = useState<'Easy' | 'Medium' | 'Hard' | 'Mixed'>('Mixed');
  const [questionCount, setQuestionCount] = useState(10);
  const [questionTypes, setQuestionTypes] = useState<string[]>([
    'mcq',
    'true_false',
    'fill_blank',
    'short_answer',
  ]);
  const [maxRetries, setMaxRetries] = useState(3);
  const [enableA2A, setEnableA2A] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const targetId = initialDocumentId || documentId || documents[0]?.id || '';
    if (targetId && targetId !== documentId) {
      setDocumentId(targetId);
    }
    const doc = documents.find((d) => d.id === targetId);
    if (doc) {
      if (!title) setTitle(`${doc.title} — Study Package`);
      if (!subjectArea) setSubjectArea(doc.subject_area);
    }
  }, [initialDocumentId, documents]);

  useEffect(() => {
    if (!documentId) {
      setAvailableTopics([]);
      return;
    }
    apiFetch<{ topics: Array<{ section_title: string; first_page: number }> }>(
      `/api/documents/${documentId}/topics`,
      { token }
    )
      .then((res) => setAvailableTopics(res.topics || []))
      .catch(() => setAvailableTopics([]));
  }, [documentId, token]);

  function handleDocSelect(nextId: string) {
    setDocumentId(nextId);
    setExtraDocumentIds((prev) => prev.filter((id) => id !== nextId));
    const doc = documents.find((d) => d.id === nextId);
    if (doc) {
      setTitle(`${doc.title} — Study Package`);
      setSubjectArea(doc.subject_area);
    }
  }

  function toggleExtraDoc(id: string) {
    setExtraDocumentIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  function appendTopicChip(topicName: string) {
    const current = focusTopics
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (current.some((t) => t.toLowerCase() === topicName.toLowerCase())) {
      setFocusTopics(current.filter((t) => t.toLowerCase() !== topicName.toLowerCase()).join(', '));
    } else {
      setFocusTopics([...current, topicName].join(', '));
    }
  }

  function toggleQuestionType(id: string) {
    setQuestionTypes((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((t) => t !== id)
          : prev
        : [...prev, id]
    );
  }

  async function handleStartWorkflow(e: React.FormEvent) {
    e.preventDefault();
    if (!documentId) {
      setError('Select an indexed course document first.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{ packageId: string; executionId: string }>(
        '/api/packages/generate',
        {
          method: 'POST',
          token,
          body: {
            documentId,
            documentIds: [documentId, ...extraDocumentIds],
            title: title.trim(),
            subjectArea: subjectArea.trim(),
            focusTopics: focusTopics
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
            difficulty,
            questionCount,
            questionTypes,
            maxRetries,
            enableA2A,
          },
        }
      );
      onWorkflowStarted(data.packageId);
    } catch (err: any) {
      setError(err?.message || 'Failed to initiate multi-agent workflow.');
    } finally {
      setSubmitting(false);
    }
  }

  if (documents.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <FolderUp className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">
          Upload a course document first
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          StudyForge AI requires an indexed course document in the RAG vector store before running
          the Content Analyst, Quiz Creator, and Accuracy Reviewer agents.
        </p>
        <button
          onClick={onGoToUpload}
          className="mt-5 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          Go to Upload Materials
        </button>
      </div>
    );
  }

  const otherDocs = documents.filter((d) => d.id !== documentId);

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          Configure Study Notes &amp; Quiz Generation
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Select source course material (restrict to one document or combine multiple), choose
          chapters/topics, quiz parameters, revision retries, and A2A specialist verification.
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleStartWorkflow} className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
        <div className="grid sm:grid-cols-2 gap-5">
          <div className="sm:col-span-2">
            <label htmlFor="sourceDoc" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Primary Course Material (RAG Indexed)
            </label>
            <select
              id="sourceDoc"
              value={documentId}
              onChange={(e) => handleDocSelect(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {documents.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.title} ({doc.page_count} pages · {doc.chunk_count} chunks · {doc.status})
                </option>
              ))}
            </select>
          </div>

          {otherDocs.length > 0 && (
            <div className="sm:col-span-2">
              <div className="text-xs font-semibold text-slate-700 mb-1.5">
                Include Additional Documents in RAG Context (Optional — leave unchecked to restrict strictly to primary document)
              </div>
              <div className="flex flex-wrap gap-2">
                {otherDocs.map((doc) => {
                  const selected = extraDocumentIds.includes(doc.id);
                  return (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => toggleExtraDoc(doc.id)}
                      className={`px-3 py-1.5 text-xs rounded-lg border transition-colors ${
                        selected
                          ? 'border-blue-600 bg-blue-50 text-blue-900 font-semibold'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {selected ? '✓ ' : '+ '}
                      {doc.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label htmlFor="pkgTitle" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Study Package Title
            </label>
            <input
              id="pkgTitle"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="pkgSubject" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Subject Area
            </label>
            <input
              id="pkgSubject"
              type="text"
              required
              value={subjectArea}
              onChange={(e) => setSubjectArea(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="sm:col-span-2 space-y-2">
            <label htmlFor="focusTopics" className="block text-xs font-semibold text-slate-700">
              Chapter / Focus Topics (Optional, comma-separated)
            </label>
            <input
              id="focusTopics"
              type="text"
              value={focusTopics}
              onChange={(e) => setFocusTopics(e.target.value)}
              placeholder="e.g., OSPF, Link-State Routing, Area 0 Backbone (leave blank to cover entire document)"
              className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            {availableTopics.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-slate-500 mr-1">Detected sections:</span>
                {availableTopics.slice(0, 10).map((t) => (
                  <button
                    key={t.section_title}
                    type="button"
                    onClick={() => appendTopicChip(t.section_title)}
                    className="px-2.5 py-1 text-[11px] rounded-md border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-slate-700 transition-colors"
                  >
                    {t.section_title} (p.{t.first_page})
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Difficulty & Question Count */}
        <div className="grid sm:grid-cols-3 gap-5 pt-4 border-t border-slate-200">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-2">
              Difficulty Level
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(['Easy', 'Medium', 'Hard', 'Mixed'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setDifficulty(lvl)}
                  className={`py-2 px-3 text-xs font-semibold rounded-lg border transition-colors ${
                    difficulty === lvl
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="qCount" className="block text-xs font-semibold text-slate-700 mb-2">
              Number of Questions:{' '}
              <span className="font-mono text-blue-700 tabular-nums">{questionCount}</span>
            </label>
            <div className="grid grid-cols-4 gap-1.5 mb-2">
              {QUESTION_COUNT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setQuestionCount(preset)}
                  className={`py-1.5 text-xs font-mono font-semibold rounded-md border transition-colors ${
                    questionCount === preset
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <input
              id="qCount"
              type="range"
              min={3}
              max={20}
              value={questionCount}
              onChange={(e) => setQuestionCount(Number(e.target.value))}
              className="w-full accent-blue-600"
            />
          </div>

          <div>
            <label htmlFor="retries" className="block text-xs font-semibold text-slate-700 mb-2">
              Revision Retry Limit:{' '}
              <span className="font-mono text-blue-700 tabular-nums">{maxRetries}</span>
            </label>
            <input
              id="retries"
              type="range"
              min={1}
              max={3}
              value={maxRetries}
              onChange={(e) => setMaxRetries(Number(e.target.value))}
              className="w-full accent-blue-600 mt-2"
            />
            <div className="text-xs text-slate-500 mt-1">
              Up to {maxRetries} AI revision attempt{maxRetries > 1 ? 's' : ''} before excluding
              unsupported items.
            </div>
          </div>
        </div>

        {/* Question Formats */}
        <div className="pt-4 border-t border-slate-200">
          <label className="block text-xs font-semibold text-slate-700 mb-2">
            Question Formats
          </label>
          <div className="grid sm:grid-cols-4 gap-2.5">
            {QUESTION_TYPE_OPTIONS.map((opt) => {
              const active = questionTypes.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => toggleQuestionType(opt.id)}
                  className={`py-2.5 px-3 text-xs font-semibold rounded-lg border text-left transition-colors ${
                    active
                      ? 'border-blue-600 bg-blue-50 text-blue-900'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* A2A Specialist Toggle */}
        <div className="pt-4 border-t border-slate-200 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <Network className="w-5 h-5 text-violet-700 mt-0.5 shrink-0" />
            <div>
              <div className="text-sm font-semibold text-slate-900">
                Enable A2A Subject Matter Expert Specialist
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Allow Accuracy Reviewer to discover and query the external A2A SME HTTP service for
                complex technical verification while keeping uploaded course material authoritative.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enableA2A}
            onClick={() => setEnableA2A((v) => !v)}
            className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${
              enableA2A ? 'bg-violet-700' : 'bg-slate-300'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                enableA2A ? 'translate-x-5.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        {/* Submit */}
        <div className="pt-5 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Workflow className="w-4 h-4 text-blue-600" />
            Runs Content Analyst → Quiz Creator → Accuracy Reviewer + A2A → Teacher Approval Gate
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
          >
            {submitting ? 'Triggering Workflow...' : 'Start Multi-Agent Generation'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </form>
    </div>
  );
}
