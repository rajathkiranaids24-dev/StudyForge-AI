import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Network, RefreshCw, ShieldCheck } from 'lucide-react';
import { apiFetch, formatDateTime, statusColorClass } from '../lib/api';
import type { PackageDetailResponse, PageId, SystemStatus } from '../types';

interface AccuracyReportPageProps {
  token: string;
  packageId: string | null;
  systemStatus: SystemStatus | null;
  onNavigate: (page: PageId) => void;
}

export function AccuracyReportPage({
  token,
  packageId,
  systemStatus,
  onNavigate,
}: AccuracyReportPageProps) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAgentCard, setShowAgentCard] = useState(false);

  async function loadReport(id: string) {
    setLoading(true);
    setError(null);
    try {
      const d = await apiFetch<PackageDetailResponse>(`/api/packages/${id}`, { token });
      setDetail(d);
    } catch (err: any) {
      setError(err?.message || 'Failed to load accuracy report.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!packageId) return;
    void loadReport(packageId);
  }, [packageId, token]);

  async function handleRerunReview() {
    if (!packageId) return;
    setRerunning(true);
    setError(null);
    try {
      await apiFetch(`/api/packages/${packageId}/review`, { method: 'POST', token });
      await loadReport(packageId);
    } catch (err: any) {
      setError(err?.message || 'Failed to re-run accuracy review.');
    } finally {
      setRerunning(false);
    }
  }

  if (!packageId) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <ShieldCheck className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">Select a study package</h2>
        <p className="mt-2 text-sm text-slate-600">
          Choose a generated package from the top dropdown to audit RAG verification scores,
          revision diffs, unsupported questions, and A2A specialist interactions.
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

  if (loading) return <div className="text-sm text-slate-500 py-8">Loading accuracy audit...</div>;
  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        {error}
      </div>
    );
  }
  if (!detail) return null;

  const verifiedQs = detail.questions.filter((q) => q.verificationStatus === 'Verified');
  const revisedQs = detail.questions.filter((q) => q.revisionCount > 0);
  const unsupportedQs = detail.questions.filter((q) => q.verificationStatus === 'Unsupported');
  const rejectedQs = detail.questions.filter((q) => q.verificationStatus === 'Rejected');
  const excludedQs = [...unsupportedQs, ...rejectedQs];
  const notesReview = detail.reviews.find((r) => r.review_target === 'notes');
  const failedA2ACalls = detail.a2aInteractions.filter((a) => a.http_status === 0 || a.http_status >= 400);
  const avgConfidence =
    detail.questions.length > 0
      ? Math.round(
          detail.questions.reduce((acc, q) => acc + q.confidenceScore, 0) / detail.questions.length
        )
      : 0;

  return (
    <div className="space-y-8">
      {/* Header & Summary Strip */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Accuracy &amp; Evidence Audit Report
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {detail.package.title} · Source: {detail.package.document_title} · Avg Confidence: {avgConfidence}%
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={handleRerunReview}
            disabled={rerunning}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rerunning ? 'animate-spin' : ''}`} />
            {rerunning ? 'Re-verifying...' : 'Re-run Accuracy Review'}
          </button>
          <button
            onClick={() => onNavigate('approval')}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap"
          >
            Proceed to Teacher Approval
          </button>
        </div>
      </div>

      {(!systemStatus?.a2a?.online || failedA2ACalls.length > 0) && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
          <div>
            <span className="font-semibold">A2A Subject Matter Expert Service Unavailable: </span>
            {systemStatus?.a2a?.error ||
              'One or more A2A RPC calls could not reach the external SME service. Verification fell back to local RAG evidence.'}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Total Reviewed</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {detail.questions.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">VERIFIED</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {verifiedQs.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Revised (Loop)</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {revisedQs.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">UNSUPPORTED</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-red-700 tabular-nums">
            {unsupportedQs.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">REJECTED</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-red-800 tabular-nums">
            {rejectedQs.length}
          </div>
        </div>
      </div>

      {notesReview && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900">Study Notes Grounding Audit</span>
            <span className={`font-mono font-semibold ${statusColorClass(notesReview.status)}`}>
              {notesReview.status} ({Math.round(notesReview.confidence_score)}%)
            </span>
          </div>
          <p className="text-sm text-slate-700">{notesReview.reviewer_feedback}</p>
        </div>
      )}

      {/* Unsupported / Excluded Questions Callout */}
      {excludedQs.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-red-800">
            <AlertTriangle className="w-4 h-4" />
            Excluded Unsupported / Rejected Questions ({excludedQs.length})
          </div>
          <p className="text-xs text-red-700">
            These questions failed evidence verification even after the configured retry limit and
            are automatically excluded from the approved student quiz.
          </p>
          <div className="space-y-2.5 pt-2">
            {excludedQs.map((q) => (
              <div key={q.id} className="p-3.5 bg-white border border-red-200 rounded-lg text-sm">
                <div className="font-mono text-xs text-red-700 font-semibold">
                  Q{q.questionIndex} · {q.verificationStatus} · Confidence {Math.round(q.confidenceScore)}%
                </div>
                <div className="mt-1 font-medium text-slate-900">{q.questionText}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Per-Question Verification Breakdown */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Question-by-Question RAG Evidence Verification
          </h3>
        </div>
        <div className="divide-y divide-slate-200">
          {detail.questions.map((q) => {
            const qReviews = detail.reviews.filter((r) => r.question_id === q.id);
            const latestReview = qReviews[0];
            return (
              <div key={q.id} className="p-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-mono text-slate-600">
                    Q{q.questionIndex} · {q.topic} · {q.difficulty}
                  </div>
                  <div className="flex items-center gap-3 font-mono tabular-nums">
                    <span className={`font-semibold ${statusColorClass(q.verificationStatus)}`}>
                      {q.verificationStatus}
                    </span>
                    <span>Confidence: {Math.round(q.confidenceScore)}%</span>
                    {latestReview?.a2a_consulted === 1 && (
                      <span className="text-violet-700 font-semibold">A2A Verified</span>
                    )}
                  </div>
                </div>

                <div className="text-sm font-semibold text-slate-900">{q.questionText}</div>
                <div className="text-xs text-slate-600">
                  <span className="font-semibold text-slate-800">Answer: </span>
                  {q.correctAnswer}
                </div>

                {latestReview && (
                  <div className="pt-2 space-y-2">
                    <div className="text-xs text-slate-700">
                      <span className="font-semibold text-slate-900">Reviewer Feedback: </span>
                      {latestReview.reviewer_feedback}
                    </div>
                    {latestReview.retrievedEvidence?.length > 0 && (
                      <div className="grid md:grid-cols-2 gap-2.5 pt-1">
                        {latestReview.retrievedEvidence.slice(0, 2).map((ev, i) => (
                          <div
                            key={i}
                            className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600"
                          >
                            <div className="font-mono text-[11px] text-slate-500 mb-1 tabular-nums">
                              RAG Evidence · Page {ev.pageNumber}
                              {(ev as any).sectionTitle ? ` · ${(ev as any).sectionTitle}` : ''}
                              {(ev as any).chunkId ? ` · Chunk ${(ev as any).chunkId.slice(0, 8)}` : ''}
                              {' · '}Similarity {(ev.similarity * 100).toFixed(1)}%
                            </div>
                            <p className="line-clamp-3">{ev.excerpt}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Revision History Diffs */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
          <RefreshCw className="w-4 h-4 text-amber-700" />
          <h3 className="font-display text-base font-semibold text-slate-900">
            Automated &amp; Teacher Revision History ({detail.revisions.length})
          </h3>
        </div>

        {detail.revisions.length === 0 ? (
          <div className="text-xs text-slate-500 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            All questions passed initial verification without requiring revision iterations.
          </div>
        ) : (
          <div className="space-y-4">
            {detail.revisions.map((rev) => (
              <div key={rev.id} className="p-4 rounded-lg border border-slate-200 space-y-3 text-xs">
                <div className="flex items-center justify-between text-slate-500 font-mono">
                  <span>Iteration #{rev.iteration} · {rev.outcome_status}</span>
                  <span>{formatDateTime(rev.created_at)}</span>
                </div>
                <div className="text-amber-800">
                  <span className="font-semibold">Reviewer Feedback: </span>
                  {rev.reviewer_feedback}
                </div>
                <div className="grid md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                  <div>
                    <div className="font-semibold text-slate-500 mb-1">Before Revision</div>
                    <div className="text-slate-700">{rev.previous_question}</div>
                    <div className="mt-1 text-slate-500">Answer: {rev.previous_answer}</div>
                  </div>
                  <div>
                    <div className="font-semibold text-emerald-700 mb-1">After Revision</div>
                    <div className="text-slate-900 font-medium">{rev.revised_question}</div>
                    <div className="mt-1 text-emerald-800">Answer: {rev.revised_answer}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* A2A Subject Matter Expert Interactions & Live Agent Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Network className="w-4 h-4 text-violet-700" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              A2A Subject Matter Expert Service Log ({detail.a2aInteractions.length})
            </h3>
          </div>
          <button
            onClick={() => setShowAgentCard((v) => !v)}
            className="text-xs font-semibold text-violet-700 hover:text-violet-900"
          >
            {showAgentCard ? 'Hide A2A Agent Card JSON' : 'Inspect Live /.well-known/agent.json'}
          </button>
        </div>

        {showAgentCard && systemStatus?.a2a?.card && (
          <pre className="p-4 rounded-lg bg-[#0B1221] text-slate-200 font-mono text-xs overflow-x-auto">
            {JSON.stringify(systemStatus.a2a.card, null, 2)}
          </pre>
        )}

        {detail.a2aInteractions.length === 0 ? (
          <div className="text-xs text-slate-500">
            No A2A specialist consultations were recorded for this package.
          </div>
        ) : (
          <div className="space-y-3">
            {detail.a2aInteractions.map((item) => {
              const data = item.responsePayload?.result?.artifacts?.[0]?.parts?.[0]?.data;
              return (
                <div
                  key={item.id}
                  className="p-4 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-violet-800">
                      {item.agent_name} · Verdict: {item.specialist_verdict}
                    </span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      HTTP {item.http_status} · {item.latency_ms}ms · {formatDateTime(item.created_at)}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    Discovery Card: {item.agent_card_url} · Method: {item.rpc_method}
                  </div>
                  {data && (
                    <div className="space-y-1.5 pt-1 text-slate-700">
                      <div>
                        <span className="font-semibold text-slate-900">Technical Explanation: </span>
                        {data.technicalExplanation}
                      </div>
                      {data.terminologyClarification && (
                        <div>
                          <span className="font-semibold text-slate-900">Terminology: </span>
                          {data.terminologyClarification}
                        </div>
                      )}
                      <div className="text-slate-600">
                        <span className="font-semibold text-slate-800">
                          Course Authority Rule:{' '}
                        </span>
                        {data.courseMaterialAuthorityNote}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
