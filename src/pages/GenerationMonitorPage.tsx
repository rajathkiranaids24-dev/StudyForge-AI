import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Network,
  RefreshCw,
  Workflow,
} from 'lucide-react';
import { apiFetch, formatDateTime, statusColorClass } from '../lib/api';
import type { PackageDetailResponse, PageId } from '../types';

interface GenerationMonitorPageProps {
  token: string;
  packageId: string | null;
  onNavigate: (page: PageId) => void;
  onPackagesRefresh: () => Promise<void>;
}

export function GenerationMonitorPage({
  token,
  packageId,
  onNavigate,
  onPackagesRefresh,
}: GenerationMonitorPageProps) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveMetrics, setLiveMetrics] = useState<{
    totalGenerated: number;
    verifiedCount: number;
    revisedCount: number;
    unsupportedCount: number;
    a2aConsultations: number;
  } | null>(null);
  const [liveLog, setLiveLog] = useState<Array<{ time: string; source: string; message: string }>>(
    []
  );

  async function loadDetail(id: string) {
    try {
      const data = await apiFetch<PackageDetailResponse>(`/api/packages/${id}`, { token });
      setDetail(data);
      setLiveMetrics({
        totalGenerated: data.questions.length,
        verifiedCount: data.questions.filter((q) => q.verificationStatus === 'Verified').length,
        revisedCount: data.questions.filter((q) => q.revisionCount > 0).length,
        unsupportedCount: data.questions.filter(
          (q) => q.verificationStatus === 'Unsupported' || q.verificationStatus === 'Rejected'
        ).length,
        a2aConsultations: data.a2aInteractions.length,
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to load workflow state.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!packageId) return;
    setLoading(true);
    setError(null);
    setLiveLog([]);
    void loadDetail(packageId);

    const es = new EventSource(
      `/api/packages/${packageId}/stream?token=${encodeURIComponent(token)}`
    );

    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data);
        const ts = new Date(parsed.timestamp).toLocaleTimeString();

        if (parsed.type === 'agent_status') {
          setDetail((prev) =>
            prev
              ? {
                  ...prev,
                  package: {
                    ...prev.package,
                    agentStates: parsed.data.agentStates || prev.package.agentStates,
                  },
                }
              : prev
          );
          setLiveLog((prev) => [
            { time: ts, source: parsed.data.agentKey, message: `${parsed.data.status}: ${parsed.data.detail}` },
            ...prev.slice(0, 40),
          ]);
        } else if (parsed.type === 'stage_change') {
          setDetail((prev) =>
            prev
              ? {
                  ...prev,
                  package: {
                    ...prev.package,
                    status: parsed.data.status,
                    current_stage: parsed.data.currentStage,
                    agentStates: parsed.data.agentStates || prev.package.agentStates,
                  },
                }
              : prev
          );
          setLiveLog((prev) => [
            { time: ts, source: 'Workflow Stage', message: parsed.data.currentStage },
            ...prev.slice(0, 40),
          ]);
        } else if (parsed.type === 'metrics_update') {
          setLiveMetrics({
            totalGenerated: parsed.data.totalGenerated,
            verifiedCount: parsed.data.verifiedCount,
            revisedCount: parsed.data.revisedCount,
            unsupportedCount: parsed.data.unsupportedCount,
            a2aConsultations: parsed.data.a2aConsultations,
          });
        } else if (parsed.type === 'a2a_interaction') {
          setLiveLog((prev) => [
            {
              time: ts,
              source: 'A2A Specialist',
              message: `HTTP ${parsed.data.httpStatus} (${parsed.data.latencyMs}ms) — Verdict: ${parsed.data.verdict}`,
            },
            ...prev.slice(0, 40),
          ]);
          void loadDetail(packageId);
        } else if (parsed.type === 'n8n_node') {
          setLiveLog((prev) => [
            {
              time: ts,
              source: `n8n · ${parsed.data.node}`,
              message: `${parsed.data.nodeStatus}: ${parsed.data.detail}`,
            },
            ...prev.slice(0, 40),
          ]);
          void loadDetail(packageId);
        } else if (parsed.type === 'completed' || parsed.type === 'error') {
          void loadDetail(packageId);
          void onPackagesRefresh();
        }
      } catch {
        // ignore malformed SSE chunk
      }
    };

    // Periodic refresh while running in case SSE dropped
    const poll = setInterval(() => {
      void loadDetail(packageId);
    }, 5000);

    return () => {
      es.close();
      clearInterval(poll);
    };
  }, [packageId, token]);

  async function handleRetry() {
    if (!packageId) return;
    setRetrying(true);
    setError(null);
    try {
      await apiFetch(`/api/packages/${packageId}/retry`, { method: 'POST', token });
      await loadDetail(packageId);
    } catch (err: any) {
      setError(err?.message || 'Retry failed.');
    } finally {
      setRetrying(false);
    }
  }

  if (!packageId) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <Activity className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">
          No active generation run selected
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Start a new multi-agent generation workflow to monitor live agent execution, RAG
          verification, A2A specialist calls, and n8n node transitions.
        </p>
        <button
          onClick={() => onNavigate('settings')}
          className="mt-5 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          Configure Generation Run
        </button>
      </div>
    );
  }

  if (loading && !detail) {
    return <div className="text-sm text-slate-500 py-8">Connecting to live workflow monitor...</div>;
  }

  const pkg = detail?.package;
  const states = pkg?.agentStates;
  const latestExec = detail?.workflowExecutions?.[0];
  const isRunning = pkg?.status === 'Processing' || pkg?.status === 'Under AI Review';

  const agentCards = [
    {
      key: 'contentAnalyst',
      title: 'Agent 1 · Content Analyst',
      role: 'RAG extraction, structured notes & exam topics',
      entry: states?.contentAnalyst,
    },
    {
      key: 'quizCreator',
      title: 'Agent 2 · Quiz Creator',
      role: 'Multi-format question generation & revisions',
      entry: states?.quizCreator,
    },
    {
      key: 'accuracyReviewer',
      title: 'Agent 3 · Accuracy Reviewer',
      role: 'Evidence verification & quality gate',
      entry: states?.accuracyReviewer,
    },
    {
      key: 'smeAgent',
      title: 'A2A · Subject Matter Expert',
      role: 'External HTTP JSON-RPC 2.0 specialist service',
      entry: states?.smeAgent,
    },
    {
      key: 'n8nWorkflow',
      title: 'n8n Workflow Orchestrator',
      role:
        latestExec?.mode === 'external_n8n'
          ? 'External n8n Webhook'
          : 'External n8n Unavailable (Local HTTP Step Runner)',
      entry: states?.n8nWorkflow,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-[#0B1221] text-white rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div>
          <div className="text-xs font-mono text-blue-300">
            Execution ID: {latestExec?.execution_id || 'Initializing'} · Stage: {pkg?.current_stage}
          </div>
          <h2 className="mt-1 font-display text-xl font-bold text-white">{pkg?.title}</h2>
          <div className="mt-1 text-xs text-slate-300">
            Status: <span className="font-semibold text-white">{pkg?.status}</span> · Source:{' '}
            {pkg?.document_title}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isRunning && (
            <div className="inline-flex items-center gap-2 text-xs font-medium text-blue-300">
              <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
              Live SSE stream connected
            </div>
          )}

          {pkg?.error_message && (
            <button
              onClick={handleRetry}
              disabled={retrying}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {retrying ? 'Retrying...' : 'Retry Failed Workflow'}
            </button>
          )}

          {pkg?.status === 'Awaiting Teacher Approval' && (
            <button
              onClick={() => onNavigate('approval')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg"
            >
              Open Teacher Approval Dashboard
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {(error || pkg?.error_message) && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error || pkg?.error_message}
        </div>
      )}

      {/* Live Question Verification Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Questions Generated</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {liveMetrics?.totalGenerated ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Verified</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {liveMetrics?.verifiedCount ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Revised via Loop</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {liveMetrics?.revisedCount ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Unsupported / Excluded</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-red-700 tabular-nums">
            {liveMetrics?.unsupportedCount ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">A2A SME Calls</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-violet-700 tabular-nums">
            {liveMetrics?.a2aConsultations ?? 0}
          </div>
        </div>
      </div>

      {/* 5 Agent / Service Status Cards */}
      <div className="grid md:grid-cols-2 lg:grid-cols-5 gap-4">
        {agentCards.map((card) => {
          const st = card.entry?.status || 'idle';
          return (
            <div key={card.key} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs font-semibold capitalize ${statusColorClass(st)}`}>
                    {st.replace('_', ' ')}
                  </span>
                  {st === 'completed' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
                </div>
                <h3 className="mt-2 font-display text-sm font-semibold text-slate-900">
                  {card.title}
                </h3>
                <p className="mt-1 text-xs text-slate-500">{card.role}</p>
              </div>
              <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-700 leading-relaxed">
                {card.entry?.detail || 'Standing by'}
              </div>
            </div>
          );
        })}
      </div>

      {/* n8n Node Execution Timeline + A2A Interactions Log */}
      <div className="grid lg:grid-cols-2 gap-6">
        {/* n8n Timeline */}
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <Workflow className="w-4 h-4 text-blue-600" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                n8n Workflow Execution Log
              </h3>
            </div>
            <span className="font-mono text-xs text-slate-500">
              {latestExec?.status || 'pending'}
            </span>
          </div>

          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {(latestExec?.events || []).map((ev, idx) => (
              <div
                key={`${ev.timestamp}-${idx}`}
                className="pb-3 border-b border-slate-100 last:border-b-0"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-800">{ev.node}</span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {formatDateTime(ev.timestamp)}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-600">{ev.detail}</div>
              </div>
            ))}
            {(latestExec?.events || []).length === 0 && (
              <div className="text-xs text-slate-500">Waiting for workflow node events...</div>
            )}
          </div>
        </div>

        {/* A2A Specialist Interactions + Live Event Stream */}
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <Network className="w-4 h-4 text-violet-700" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                A2A Subject Matter Expert Interactions
              </h3>
            </div>
            <span className="font-mono text-xs text-violet-700 tabular-nums">
              {detail?.a2aInteractions?.length || 0} RPC calls
            </span>
          </div>

          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {(detail?.a2aInteractions || []).map((call) => (
              <div
                key={call.id}
                className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/60 space-y-1"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-violet-800">{call.specialist_verdict}</span>
                  <span className="font-mono text-slate-500 tabular-nums">
                    HTTP {call.http_status} · {call.latency_ms}ms
                  </span>
                </div>
                <div className="text-xs font-mono text-slate-500 truncate">
                  POST {call.rpc_method} · Card: {call.agent_card_url}
                </div>
                <div className="text-xs text-slate-700">
                  {call.responsePayload?.result?.artifacts?.[0]?.parts?.[0]?.data
                    ?.technicalExplanation || 'Specialist verification logged.'}
                </div>
              </div>
            ))}
            {(detail?.a2aInteractions || []).length === 0 && (
              <div className="text-xs text-slate-500">
                {liveLog.length > 0
                  ? 'A2A specialist is invoked during Agent 3 (Accuracy Reviewer) technical verification.'
                  : 'No A2A specialist consultations recorded yet for this run.'}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Quick Post-Run Navigation */}
      {detail?.notes && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="text-sm text-slate-700">
            Generated artifacts are ready for inspection.
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => onNavigate('notes')}
              className="px-3.5 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg"
            >
              View Study Notes
            </button>
            <button
              onClick={() => onNavigate('quiz')}
              className="px-3.5 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg"
            >
              Preview Quiz
            </button>
            <button
              onClick={() => onNavigate('accuracy')}
              className="px-3.5 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg"
            >
              Inspect Accuracy Report
            </button>
            <button
              onClick={() => onNavigate('approval')}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
            >
              Teacher Approval Workbench
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
