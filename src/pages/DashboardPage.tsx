import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Download,
  FileText,
  FolderUp,
  Network,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { formatDateTime, statusColorClass } from '../lib/api';
import type {
  PageId,
  StudyPackageSummary,
  SystemStatus,
  UploadedDocument,
  User,
} from '../types';

interface DashboardPageProps {
  user: User;
  documents: UploadedDocument[];
  packages: StudyPackageSummary[];
  systemStatus: SystemStatus | null;
  onNavigate: (page: PageId) => void;
  onOpenPackage: (packageId: string, targetPage: PageId) => void;
}

export function DashboardPage({
  user,
  documents,
  packages,
  systemStatus,
  onNavigate,
  onOpenPackage,
}: DashboardPageProps) {
  const awaitingApproval = packages.filter((p) => p.status === 'Awaiting Teacher Approval');
  const publishedPackages = packages.filter((p) => p.status === 'Published');
  const totalVerified = packages.reduce((acc, p) => acc + (p.total_verified || 0), 0);
  const totalQuestions = packages.reduce((acc, p) => acc + (p.total_requested || 0), 0);
  const verificationRate =
    totalQuestions > 0 ? Math.round((totalVerified / totalQuestions) * 100) : 0;

  return (
    <div className="space-y-8">
      {/* Missing Gemini API Key Banner */}
      {systemStatus && !systemStatus.geminiConfigured && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
            <div>
              <span className="font-semibold">GEMINI_API_KEY is not configured. </span>
              <span className="text-amber-800">
                Add your Gemini API key in <code className="font-mono">.env</code> to enable RAG
                embeddings, study notes, quiz generation, and accuracy review.
              </span>
            </div>
          </div>
          <button
            onClick={() => onNavigate('config')}
            className="px-3.5 py-1.5 text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 rounded-lg whitespace-nowrap shrink-0"
          >
            Open Settings
          </button>
        </div>
      )}

      {/* Welcome & Quick Action Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Welcome back, {user.fullName}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {user.role === 'teacher'
              ? 'Manage course materials, monitor multi-agent verification, and approve study packages for publication.'
              : 'Upload your study materials to generate personal notes and quizzes, or take teacher-published assessments.'}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => onNavigate('upload')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <FolderUp className="w-4 h-4 text-slate-500" />
            Upload Material
          </button>
          <button
            onClick={() => onNavigate('settings')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
          >
            Generate Notes &amp; Quiz
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 4-Column Metric Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Accessible Documents</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {documents.length}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {documents.reduce((acc, d) => acc + d.chunk_count, 0)} RAG chunks indexed
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Study Packages</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {packages.length}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {publishedPackages.length} published to library
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Awaiting Teacher Approval</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {awaitingApproval.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">Mandatory human-in-the-loop gate</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Question Verification Rate</div>
          <div className="mt-2 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {totalQuestions > 0 ? `${verificationRate}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {totalVerified} of {totalQuestions} verified by RAG
          </div>
        </div>
      </div>

      {/* Main Grid: Recent Packages + System Architecture Status */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                {user.role === 'teacher' ? 'Generated Study Packages' : 'My Study Packages & Published Courses'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Track multi-agent pipeline progress, verification counts, and teacher approval state.
              </p>
            </div>
            {user.role === 'teacher' && awaitingApproval.length > 0 && (
              <button
                onClick={() => onOpenPackage(awaitingApproval[0].id, 'approval')}
                className="text-xs font-semibold text-blue-600 hover:text-blue-800 whitespace-nowrap"
              >
                Review Pending ({awaitingApproval.length})
              </button>
            )}
          </div>

          {packages.length === 0 ? (
            <div className="p-10 text-center">
              <FileText className="w-8 h-8 text-slate-300 mx-auto mb-3" />
              <div className="text-sm font-semibold text-slate-800">
                No study packages generated yet
              </div>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                Upload a course document or load the bundled sample lecture notes, then trigger a
                multi-agent generation run.
              </p>
              <button
                onClick={() => onNavigate('upload')}
                className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                Upload or Load Sample Material
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Study Package</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Verified</th>
                    <th className="py-3 px-4 text-right">A2A Calls</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {packages.map((pkg) => (
                    <tr key={pkg.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-5">
                        <div className="font-medium text-slate-900">{pkg.title}</div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {pkg.document_title} · {formatDateTime(pkg.created_at)}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`text-xs font-semibold ${statusColorClass(pkg.status)}`}>
                          {pkg.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                        {pkg.total_verified ?? 0}/{pkg.total_requested ?? 0}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-violet-700">
                        {pkg.a2a_count ?? 0}
                      </td>
                      <td className="py-3.5 px-5 text-right">
                        <div className="inline-flex items-center gap-3 text-xs font-medium">
                          {(pkg.status === 'Processing' || pkg.status === 'Under AI Review') && (
                            <button
                              onClick={() => onOpenPackage(pkg.id, 'monitor')}
                              className="text-blue-600 hover:underline whitespace-nowrap"
                            >
                              Monitor
                            </button>
                          )}
                          <button
                            onClick={() => onOpenPackage(pkg.id, 'notes')}
                            className="text-slate-700 hover:text-blue-600 whitespace-nowrap"
                          >
                            Notes
                          </button>
                          <button
                            onClick={() => onOpenPackage(pkg.id, 'take-quiz')}
                            className="text-slate-700 hover:text-blue-600 whitespace-nowrap"
                          >
                            Take Quiz
                          </button>
                          {user.role === 'teacher' && (
                            <button
                              onClick={() => onOpenPackage(pkg.id, 'approval')}
                              className="text-blue-600 hover:underline font-semibold whitespace-nowrap"
                            >
                              Approve
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right Column: Live Service Integrations */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Platform Services
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Live connectivity for Gemini AI, RAG, A2A specialist, and n8n webhook automation.
            </p>

            <div className="mt-5 space-y-4 divide-y divide-slate-100">
              <div className="pt-1 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Network className="w-4 h-4 text-violet-700 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-slate-900">
                      A2A Specialist Service
                    </div>
                    <div className="text-xs text-slate-500 font-mono mt-0.5 break-all">
                      {systemStatus?.a2a?.cardUrl || 'http://127.0.0.1:4100/.well-known/agent.json'}
                    </div>
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold shrink-0 ${
                    systemStatus?.a2a?.online ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {systemStatus?.a2a?.online ? 'Connected' : 'Offline'}
                </span>
              </div>

              <div className="pt-4 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Workflow className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-slate-900">
                      External n8n Webhook
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {systemStatus?.n8n?.externalWebhookConfigured
                        ? 'External n8n Webhook configured'
                        : 'Not configured (using local HTTP step runner)'}
                    </div>
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold shrink-0 ${
                    systemStatus?.n8n?.externalWebhookConfigured
                      ? 'text-emerald-700'
                      : 'text-amber-700'
                  }`}
                >
                  {systemStatus?.n8n?.externalWebhookConfigured ? 'Configured' : 'Unavailable'}
                </span>
              </div>

              <div className="pt-4 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-slate-900">RAG &amp; Gemini API</div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {systemStatus?.rag?.embeddingModel || 'gemini-embedding-001'} ·{' '}
                      {systemStatus?.rag?.chromaOnline ? 'ChromaDB + SQLite' : 'SQLite Vector Index'}
                    </div>
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold shrink-0 ${
                    systemStatus?.geminiConfigured ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {systemStatus?.geminiConfigured ? 'Active' : 'Key Missing'}
                </span>
              </div>
            </div>

            <div className="mt-5 pt-4 border-t border-slate-200 space-y-2">
              <a
                href="/api/system/n8n-workflow-export"
                download="studyforge-n8n-workflow.json"
                className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                Download n8n Workflow JSON
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
