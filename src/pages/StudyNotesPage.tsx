import React, { useEffect, useState } from 'react';
import { BookOpen, Check, Copy, Download, FileText, RefreshCw } from 'lucide-react';
import { apiFetch, statusColorClass } from '../lib/api';
import type { PackageDetailResponse, PageId } from '../types';

interface StudyNotesPageProps {
  token: string;
  packageId: string | null;
  onNavigate: (page: PageId) => void;
}

export function StudyNotesPage({ token, packageId, onNavigate }: StudyNotesPageProps) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regenTopic, setRegenTopic] = useState('');
  const [availableTopics, setAvailableTopics] = useState<
    Array<{ section_title: string; first_page: number }>
  >([]);
  const [regenerating, setRegenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<
    'sections' | 'definitions' | 'concepts' | 'examples' | 'comparisons' | 'exam' | 'sources'
  >('sections');

  async function loadNotes(id: string) {
    setLoading(true);
    setError(null);
    try {
      const d = await apiFetch<PackageDetailResponse>(`/api/packages/${id}`, { token });
      setDetail(d);
      if (d.package?.document_id) {
        apiFetch<{ topics: Array<{ section_title: string; first_page: number }> }>(
          `/api/documents/${d.package.document_id}/topics`,
          { token }
        )
          .then((t) => setAvailableTopics(t.topics || []))
          .catch(() => setAvailableTopics([]));
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load study notes.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!packageId) return;
    void loadNotes(packageId);
  }, [packageId, token]);

  function buildMarkdown(): string {
    if (!detail?.notes) return '';
    const n = detail.notes;
    const lines: string[] = [
      `# ${detail.package.title}`,
      `Source: ${detail.package.document_title} | Status: ${detail.package.status}`,
      '',
      '## Topic Introduction',
      n.overview,
      '',
      '## Structured Study Notes',
      ...n.sections.flatMap((s) => [
        `### ${s.title} (Pages: ${s.sourcePages.join(', ')})`,
        s.subtopics.length > 0 ? `Important Points: ${s.subtopics.join(' | ')}` : '',
        s.summary,
        '',
        s.detailedNotes,
        '',
      ]),
      '## Key Definitions',
      ...n.definitions.map((d) => `- **${d.term}** (p.${d.pageNumber}): ${d.definition}`),
      '',
      '## Key Concepts & Formulas',
      ...n.keyConcepts.map(
        (c) =>
          `- **${c.name}** (p.${c.pageNumber}): ${c.explanation}${
            c.formulaOrRule ? ` | Formula/Rule: \`${c.formulaOrRule}\`` : ''
          }`
      ),
      '',
      ...(n.examples && n.examples.length > 0
        ? [
            '## Worked Examples',
            ...n.examples.map((ex) => `- **${ex.title}** (p.${ex.pageNumber}): ${ex.example}`),
            '',
          ]
        : []),
      ...(n.comparisons && n.comparisons.length > 0
        ? [
            '## Differences & Comparisons',
            ...n.comparisons.flatMap((cmp) => [
              `### ${cmp.title}: ${cmp.itemA} vs ${cmp.itemB} (p.${cmp.pageNumber})`,
              ...cmp.differences.map((diff) => `- ${diff}`),
              '',
            ]),
          ]
        : []),
      ...(n.revisionNotes && n.revisionNotes.length > 0
        ? ['## Short Revision Notes', ...n.revisionNotes.map((r) => `- ${r}`), '']
        : []),
      '## Important Exam Points',
      ...n.examTopics.map(
        (e) => `- **${e.topic}** [${e.priority}] (p.${e.pageNumbers.join(', ')}): ${e.rationale}`
      ),
      '',
      '## Summary',
      n.summary || n.overview,
    ];
    return lines.filter((l) => l !== undefined).join('\n');
  }

  function handleExportMarkdown() {
    if (!detail?.notes) return;
    const md = buildMarkdown();
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.package.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-notes.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCopyNotes() {
    const md = buildMarkdown();
    if (!md) return;
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  }

  async function handleRegenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!packageId) return;
    setRegenerating(true);
    setError(null);
    try {
      await apiFetch(`/api/packages/${packageId}/notes/regenerate`, {
        method: 'POST',
        token,
        body: { focusTopics: regenTopic.trim() },
      });
      await loadNotes(packageId);
    } catch (err: any) {
      setError(err?.message || 'Failed to regenerate study notes.');
    } finally {
      setRegenerating(false);
    }
  }

  if (!packageId) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">Select a study package</h2>
        <p className="mt-2 text-sm text-slate-600">
          Choose an existing study package from the top dropdown or generate one from uploaded
          course materials.
        </p>
        <button
          onClick={() => onNavigate('dashboard')}
          className="mt-5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          Back to Dashboard
        </button>
      </div>
    );
  }

  if (loading) return <div className="text-sm text-slate-500 py-8">Loading study notes...</div>;

  if (!detail?.notes && !error) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
        <div className="text-sm font-semibold text-slate-800">
          Study notes are still being generated by Agent 1 (Content Analyst).
        </div>
        <button
          onClick={() => onNavigate('monitor')}
          className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          View Live AI Monitor
        </button>
      </div>
    );
  }

  const notes = detail?.notes;
  const pkg = detail?.package;

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {notes && pkg && (
        <>
          {/* Header */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div className="max-w-3xl">
                <div className="text-xs text-slate-500">
                  Source: {pkg.document_title} · Subject: {pkg.subject_area} ·{' '}
                  <span className={`font-semibold ${statusColorClass(pkg.status)}`}>{pkg.status}</span> ·
                  Version {notes.version}
                </div>
                <h2 className="mt-1.5 font-display text-2xl font-bold tracking-tight text-slate-900">
                  {pkg.title}
                </h2>
                <p className="mt-3 text-sm text-slate-700 leading-relaxed">{notes.overview}</p>
                {notes.verificationNotes && (
                  <div className="mt-3 pt-3 border-t border-slate-100 text-xs text-slate-600">
                    <span className="font-semibold text-slate-800">Accuracy Reviewer Audit: </span>
                    {notes.verificationNotes}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  onClick={handleCopyNotes}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy Notes'}
                </button>
                <button
                  onClick={handleExportMarkdown}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Markdown
                </button>
              </div>
            </div>

            {/* Chapter / Topic Filter & Regenerate Bar */}
            <form
              onSubmit={handleRegenerate}
              className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center"
            >
              <select
                value={regenTopic}
                onChange={(e) => setRegenTopic(e.target.value)}
                className="sm:w-64 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                aria-label="Select detected chapter or topic"
              >
                <option value="">All Chapters / Full Document</option>
                {availableTopics.map((t) => (
                  <option key={t.section_title} value={t.section_title}>
                    {t.section_title} (p.{t.first_page})
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={regenTopic}
                onChange={(e) => setRegenTopic(e.target.value)}
                placeholder="Or enter a specific topic (e.g., OSPF, Backpropagation)..."
                className="flex-1 px-3.5 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                disabled={regenerating}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                {regenerating ? 'Regenerating...' : 'Regenerate Notes'}
              </button>
            </form>
          </div>

          {/* Segmented Section Tabs */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
            {[
              { id: 'sections', label: `Structured Notes (${notes.sections.length})` },
              { id: 'definitions', label: `Definitions (${notes.definitions.length})` },
              { id: 'concepts', label: `Concepts & Formulas (${notes.keyConcepts.length})` },
              { id: 'examples', label: `Examples & Tables (${(notes.examples?.length || 0) + (notes.tables?.length || 0)})` },
              { id: 'comparisons', label: `Comparisons (${notes.comparisons?.length || 0})` },
              { id: 'exam', label: `Exam & Revision (${notes.examTopics.length})` },
              { id: 'sources', label: `Citations (${notes.sourceReferences.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab Content */}
          {activeTab === 'sections' && (
            <div className="grid lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8 space-y-5">
                {notes.sections.map((section, idx) => (
                  <article key={idx} className="bg-white border border-slate-200 rounded-xl p-6">
                    <div className="flex items-center justify-between gap-3 text-xs text-slate-500">
                      <span className="font-mono">Section {String(idx + 1).padStart(2, '0')}</span>
                      <span className="font-mono tabular-nums">
                        Pages {section.sourcePages.join(', ')}
                      </span>
                    </div>
                    <h3 className="mt-1.5 font-display text-lg font-bold text-slate-900">
                      {section.title}
                    </h3>
                    {section.subtopics.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {section.subtopics.map((pt, i) => (
                          <span
                            key={i}
                            className="px-2.5 py-0.5 text-xs bg-blue-50 text-blue-800 rounded-md"
                          >
                            {pt}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-3 text-sm font-medium text-slate-800 leading-relaxed">
                      {section.summary}
                    </p>
                    <div className="mt-4 pt-4 border-t border-slate-100 text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                      {section.detailedNotes}
                    </div>
                  </article>
                ))}
              </div>

              <aside className="lg:col-span-4 space-y-5">
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Chapter-Wise Summaries
                  </h3>
                  <div className="divide-y divide-slate-100 space-y-4">
                    {notes.chapterSummaries.map((ch, idx) => (
                      <div key={idx} className={idx > 0 ? 'pt-4' : ''}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-sm font-semibold text-slate-900">{ch.chapter}</div>
                          <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                            p.{ch.pageNumbers.join(', ')}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 leading-relaxed">{ch.summary}</p>
                      </div>
                    ))}
                  </div>
                </div>

                {notes.summary && (
                  <div className="bg-[#0B1221] text-white rounded-xl p-6 space-y-2">
                    <div className="text-xs font-mono text-blue-300">Final Summary</div>
                    <p className="text-xs text-slate-200 leading-relaxed">{notes.summary}</p>
                  </div>
                )}
              </aside>
            </div>
          )}

          {activeTab === 'definitions' && (
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
              {notes.definitions.map((def, idx) => (
                <div key={idx} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-900">{def.term}</h3>
                    <p className="mt-1 text-sm text-slate-700 leading-relaxed max-w-3xl">
                      {def.definition}
                    </p>
                  </div>
                  <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                    Page {def.pageNumber}
                  </span>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'concepts' && (
            <div className="grid md:grid-cols-2 gap-5">
              {notes.keyConcepts.map((c, idx) => (
                <div key={idx} className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-base font-bold text-slate-900">{c.name}</h3>
                    <span className="font-mono text-xs text-slate-500 tabular-nums">
                      Page {c.pageNumber}
                    </span>
                  </div>
                  <p className="text-sm text-slate-700 leading-relaxed">{c.explanation}</p>
                  {c.formulaOrRule && (
                    <div className="p-3 rounded-lg bg-slate-900 text-slate-100 font-mono text-xs overflow-x-auto">
                      {c.formulaOrRule}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {activeTab === 'examples' && (
            <div className="space-y-6">
              {(!notes.examples || notes.examples.length === 0) &&
              (!notes.tables || notes.tables.length === 0) ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                  No explicit worked examples or tabular summaries were extracted from the source
                  passages.
                </div>
              ) : (
                <>
                  {notes.examples && notes.examples.length > 0 && (
                    <div className="grid md:grid-cols-2 gap-5">
                      {notes.examples.map((ex, idx) => (
                        <div key={idx} className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-display text-base font-bold text-slate-900">
                              {ex.title}
                            </h3>
                            <span className="font-mono text-xs text-slate-500">Page {ex.pageNumber}</span>
                          </div>
                          <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                            {ex.example}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {notes.tables && notes.tables.length > 0 && (
                    <div className="space-y-4">
                      {notes.tables.map((tbl, idx) => (
                        <div key={idx} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                            <h3 className="font-display text-sm font-bold text-slate-900">{tbl.title}</h3>
                            <span className="font-mono text-xs text-slate-500">Page {tbl.pageNumber}</span>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-sm">
                              <thead>
                                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                                  {tbl.headers.map((h, i) => (
                                    <th key={i} className="py-2.5 px-4">{h}</th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 text-slate-700">
                                {tbl.rows.map((row, rIdx) => (
                                  <tr key={rIdx}>
                                    {row.map((cell, cIdx) => (
                                      <td key={cIdx} className="py-2.5 px-4">{cell}</td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === 'comparisons' && (
            <div className="space-y-4">
              {!notes.comparisons || notes.comparisons.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                  No direct comparisons were identified in the retrieved source passages.
                </div>
              ) : (
                notes.comparisons.map((cmp, idx) => (
                  <div key={idx} className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-bold text-slate-900">
                        {cmp.title} ({cmp.itemA} vs. {cmp.itemB})
                      </h3>
                      <span className="font-mono text-xs text-slate-500">Page {cmp.pageNumber}</span>
                    </div>
                    <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-700">
                      {cmp.differences.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'exam' && (
            <div className="space-y-6">
              {notes.revisionNotes && notes.revisionNotes.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Short Notes for Quick Revision
                  </h3>
                  <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-700">
                    {notes.revisionNotes.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
                {notes.examTopics.map((item, idx) => (
                  <div key={idx} className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div>
                      <div className="text-xs font-semibold text-blue-700">
                        {item.priority} Priority · Pages {item.pageNumbers.join(', ')}
                      </div>
                      <h3 className="mt-1 font-display text-base font-semibold text-slate-900">
                        {item.topic}
                      </h3>
                      <p className="mt-1 text-sm text-slate-600 leading-relaxed">{item.rationale}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'sources' && (
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
              {notes.sourceReferences.map((ref, idx) => (
                <div key={idx} className="p-5 space-y-1.5">
                  <div className="font-mono text-xs text-slate-500 tabular-nums">
                    Document ID: {ref.documentId} · Page {ref.pageNumber}
                  </div>
                  <blockquote className="text-sm text-slate-700 italic leading-relaxed">
                    &ldquo;{ref.excerpt}&rdquo;
                  </blockquote>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
