import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  KeyRound,
  Network,
  RefreshCw,
  Settings,
  Workflow,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { SystemStatus, User } from '../types';

interface SettingsPageProps {
  user: User;
  systemStatus: SystemStatus | null;
  onRefreshStatus: () => Promise<void>;
}

export function SettingsPage({ user, systemStatus, onRefreshStatus }: SettingsPageProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [showAgentCard, setShowAgentCard] = useState(false);

  useEffect(() => {
    void onRefreshStatus();
  }, []);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Platform Settings &amp; Environment Diagnostics
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Inspect active AI provider credentials, RAG vector store configuration, A2A specialist
            health, and n8n workflow integration.
          </p>
        </div>

        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Re-check Services
        </button>
      </div>

      {/* Account Profile */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
          <Settings className="w-4 h-4 text-slate-600" />
          <h3 className="font-display text-base font-semibold text-slate-900">Account Profile</h3>
        </div>
        <div className="grid sm:grid-cols-3 gap-4 text-sm pt-1">
          <div>
            <div className="text-xs text-slate-500">Full Name</div>
            <div className="font-medium text-slate-900 mt-0.5">{user.fullName}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Email</div>
            <div className="font-mono text-xs text-slate-800 mt-1">{user.email}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Role &amp; Institution</div>
            <div className="font-medium text-slate-900 mt-0.5 capitalize">
              {user.role} · {user.institution}
            </div>
          </div>
        </div>
      </div>

      {/* Missing API Key Alert */}
      {systemStatus && !systemStatus.geminiConfigured && (
        <div className="p-5 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4" />
            GEMINI_API_KEY is missing or using placeholder value
          </div>
          <p className="text-xs text-amber-800 leading-relaxed">
            AI embeddings, Content Analyst, Quiz Creator, Accuracy Reviewer, and A2A SME reasoning
            require a valid Google Gemini API key. Create or edit the{' '}
            <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono">.env</code> file in the
            project root, set <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono">GEMINI_API_KEY=&quot;your-key&quot;</code>,
            and restart the backend server.
          </p>
        </div>
      )}

      {/* Service Integration Cards */}
      <div className="grid md:grid-cols-2 gap-5">
        {/* Gemini AI Configuration */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-600" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Gemini AI Provider
              </h3>
            </div>
            {systemStatus?.geminiConfigured ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Configured
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                <XCircle className="w-3.5 h-3.5" />
                Missing Key
              </span>
            )}
          </div>
          <div className="text-xs text-slate-600 space-y-1 font-mono">
            <div>Env Var: GEMINI_API_KEY</div>
            <div>Agent Model: {systemStatus?.geminiModel || 'gemini-3.5-flash-lite'}</div>
            <div>Embedding Model: {systemStatus?.rag?.embeddingModel || 'gemini-embedding-001'}</div>
          </div>
        </div>

        {/* RAG & Vector Store */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-700" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Database &amp; Vector Store
              </h3>
            </div>
            <span className="text-xs font-semibold text-emerald-700">Active</span>
          </div>
          <div className="text-xs text-slate-600 space-y-1 font-mono">
            <div>Primary Store: {systemStatus?.rag?.primaryStore || 'SQLite Vector Index'}</div>
            <div>Database: {systemStatus?.database?.path || 'studyforge.db'}</div>
            <div>
              ChromaDB:{' '}
              {systemStatus?.rag?.chromaConfigured
                ? systemStatus.rag.chromaOnline
                  ? 'Connected'
                  : 'Configured but unreachable'
                : 'Optional (CHROMA_URL unset)'}
            </div>
          </div>
        </div>

        {/* A2A Specialist Service */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Network className="w-4 h-4 text-violet-700" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                A2A Subject Matter Expert
              </h3>
            </div>
            {systemStatus?.a2a?.online ? (
              <span className="text-xs font-semibold text-emerald-700">
                Online ({systemStatus.a2a.latencyMs}ms)
              </span>
            ) : (
              <span className="text-xs font-semibold text-red-700">Offline</span>
            )}
          </div>
          <div className="text-xs text-slate-600 font-mono break-all space-y-1">
            <div>Endpoint: {systemStatus?.a2a?.cardUrl || 'http://127.0.0.1:4100/.well-known/agent.json'}</div>
            {systemStatus?.a2a?.error && (
              <div className="text-red-600">Error: {systemStatus.a2a.error}</div>
            )}
          </div>
          {systemStatus?.a2a?.card && (
            <button
              type="button"
              onClick={() => setShowAgentCard((v) => !v)}
              className="text-xs font-semibold text-violet-700 hover:underline"
            >
              {showAgentCard ? 'Hide A2A Agent Card' : 'View Live Agent Card JSON'}
            </button>
          )}
        </div>

        {/* n8n Workflow Integration */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Workflow className="w-4 h-4 text-blue-600" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                n8n Workflow Automation
              </h3>
            </div>
            {systemStatus?.n8n?.externalWebhookConfigured ? (
              <span className="text-xs font-semibold text-emerald-700">Connected</span>
            ) : (
              <span className="text-xs font-semibold text-amber-700">Not Configured</span>
            )}
          </div>
          <div className="text-xs text-slate-600 space-y-1">
            <div>
              {systemStatus?.n8n?.externalWebhookConfigured
                ? 'External n8n webhook URL is configured via N8N_WEBHOOK_URL.'
                : 'External n8n is unavailable (N8N_WEBHOOK_URL not set). Built-in local step runner executes HTTP workflow callbacks.'}
            </div>
          </div>
          <a
            href="/api/system/n8n-workflow-export"
            download="studyforge-n8n-workflow.json"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:underline"
          >
            <Download className="w-3.5 h-3.5" />
            Download Importable n8n Workflow JSON
          </a>
        </div>
      </div>

      {showAgentCard && systemStatus?.a2a?.card && (
        <pre className="p-4 rounded-xl bg-[#0B1221] text-slate-200 font-mono text-xs overflow-x-auto">
          {JSON.stringify(systemStatus.a2a.card, null, 2)}
        </pre>
      )}
    </div>
  );
}
