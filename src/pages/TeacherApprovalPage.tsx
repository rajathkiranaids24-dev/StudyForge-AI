import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Edit3,
  Globe,
  RefreshCw,
  Save,
  XCircle,
} from 'lucide-react';
import { apiFetch, formatDateTime, statusColorClass } from '../lib/api';
import type { PackageDetailResponse, PageId, QuizQuestionItem } from '../types';

interface TeacherApprovalPageProps {
  token: string;
  packageId: string | null;
  onPackagesRefresh: () => Promise<void>;
  onNavigate: (page: PageId) => void;
}

export function TeacherApprovalPage({
  token,
  packageId,
  onPackagesRefresh,
  onNavigate,
}: TeacherApprovalPageProps) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [comments, setComments] = useState('');
  const [acting, setActing] = useState(false);

  // Notes inline edit state
  const [editingNotes, setEditingNotes] = useState(false);
  const [draftOverview, setDraftOverview] = useState('');

  // Question inline edit state
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [draftQ, setDraftQ] = useState<{
    questionText: string;
    correctAnswer: string;
    explanation: string;
    difficulty: 'Easy' | 'Medium' | 'Hard';
    excludedFromApproved: boolean;
  } | null>(null);

  // Single question AI revision state
  const [revisingQuestionId, setRevisingQuestionId] = useState<string | null>(null);

  async function loadPackage(id: string) {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<PackageDetailResponse>(`/api/packages/${id}`, { token });
      setDetail(data);
      if (data.notes) {
        setDraftOverview(data.notes.overview);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load study package.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (packageId) {
      setNotice(null);
      void loadPackage(packageId);
    }
  }, [packageId, token]);

  async function handleSaveNotes() {
    if (!packageId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ saved: boolean; approvalInvalidated: boolean }>(
        `/api/packages/${packageId}/notes`,
        {
          method: 'PUT',
          token,
          body: { overview: draftOverview },
        }
      );
      setEditingNotes(false);
      setNotice(
        res.approvalInvalidated
          ? 'Notes saved. Previous teacher approval was invalidated and re-approval is now required before publishing.'
          : 'Study notes updated.'
      );
      await loadPackage(packageId);
      await onPackagesRefresh();
    } catch (err: any) {
      setError(err?.message || 'Could not save notes.');
    }
  }

  function startEditQuestion(q: QuizQuestionItem) {
    setEditingQuestionId(q.id);
    setDraftQ({
      questionText: q.questionText,
      correctAnswer: q.correctAnswer,
      explanation: q.explanation,
      difficulty: q.difficulty,
      excludedFromApproved: q.excludedFromApproved,
    });
  }

  async function handleSaveQuestion(questionId: string) {
    if (!packageId || !draftQ) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ saved: boolean; approvalInvalidated: boolean }>(
        `/api/packages/${packageId}/questions/${questionId}`,
        {
          method: 'PUT',
          token,
          body: draftQ,
        }
      );
      setEditingQuestionId(null);
      setDraftQ(null);
      setNotice(
        res.approvalInvalidated
          ? 'Question updated. Previous approval was automatically invalidated — please re-approve before publishing.'
          : 'Question changes saved.'
      );
      await loadPackage(packageId);
      await onPackagesRefresh();
    } catch (err: any) {
      setError(err?.message || 'Could not save question.');
    }
  }

  async function handleRequestSingleRevision(q: QuizQuestionItem) {
    if (!packageId) return;
    setRevisingQuestionId(q.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ approvalInvalidated: boolean }>(
        `/api/packages/${packageId}/questions/${q.id}/revise`,
        {
          method: 'POST',
          token,
          body: {
            feedback:
              comments.trim() ||
              'Improve clarity and verify strict grounding against retrieved course passages.',
          },
        }
      );
      setNotice(
        `Question #${q.questionIndex} revised by Quiz Creator using RAG evidence.${
          res.approvalInvalidated ? ' Previous approval was invalidated.' : ''
        }`
      );
      await loadPackage(packageId);
      await onPackagesRefresh();
    } catch (err: any) {
      setError(err?.message || 'AI revision failed.');
    } finally {
      setRevisingQuestionId(null);
    }
  }

  async function handleApprovalAction(
    action: 'Approved' | 'Revision Requested' | 'Rejected' | 'Published'
  ) {
    if (!packageId) return;
    setActing(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/packages/${packageId}/approval`, {
        method: 'POST',
        token,
        body: { action, comments: comments.trim() },
      });
      setComments('');
      setNotice(
        action === 'Published'
          ? 'Study package published to My Library for students and instructors.'
          : `Teacher decision recorded: ${action}.`
      );
      await loadPackage(packageId);
      await onPackagesRefresh();
    } catch (err: any) {
      setError(err?.message || 'Approval action failed.');
    } finally {
      setActing(false);
    }
  }

  if (!packageId) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <CheckSquare className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">
          Select a package for teacher review
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          All generated study notes and quizzes must pass teacher review before publication.
        </p>
        <button
          onClick={() => onNavigate('dashboard')}
          className="mt-5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          Go to Dashboard
        </button>
      </div>
    );
  }

  if (loading && !detail) {
    return <div className="text-sm text-slate-500 py-8">Loading approval workbench...</div>;
  }

  if (!detail) return null;

  const pkg = detail.package;
  const verifiedIncludedCount = detail.questions.filter(
    (q) => q.verificationStatus === 'Verified' && !q.excludedFromApproved
  ).length;
  const flaggedCount = detail.questions.filter(
    (q) => q.verificationStatus !== 'Verified' || q.excludedFromApproved
  ).length;

  return (
    <div className="space-y-6">
      {/* Governance Decision Bar */}
      <div className="bg-[#0B1221] text-white rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="text-xs font-mono text-blue-300">
              Mandatory Human-in-the-Loop Gate · Current Status: {pkg.status}
            </div>
            <h2 className="mt-1 font-display text-xl font-bold text-white">{pkg.title}</h2>
            <div className="mt-1 text-xs text-slate-300">
              Source: {pkg.document_title} · {verifiedIncludedCount} verified questions included ·{' '}
              {flaggedCount} flagged/excluded
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => handleApprovalAction('Approved')}
              disabled={acting || pkg.status === 'Processing' || pkg.status === 'Under AI Review'}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg whitespace-nowrap"
            >
              <CheckCircle2 className="w-4 h-4" />
              Approve Package
            </button>

            <button
              onClick={() => handleApprovalAction('Published')}
              disabled={acting || pkg.status !== 'Approved'}
              title={
                pkg.status !== 'Approved'
                  ? 'Approve the package first before publishing to My Library'
                  : 'Publish approved package to My Library'
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg whitespace-nowrap"
            >
              <Globe className="w-4 h-4" />
              Publish to Library
            </button>

            <button
              onClick={() => handleApprovalAction('Revision Requested')}
              disabled={acting}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-200 border border-amber-500/50 hover:bg-amber-950/60 rounded-lg whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Request AI Revision
            </button>

            <button
              onClick={() => handleApprovalAction('Rejected')}
              disabled={acting}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-200 border border-red-500/50 hover:bg-red-950/60 rounded-lg whitespace-nowrap"
            >
              <XCircle className="w-3.5 h-3.5" />
              Reject
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-800 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
          <input
            type="text"
            value={comments}
            onChange={(e) => setComments(e.target.value)}
            placeholder="Add reviewer comments, revision guidance, or rejection reason (logged with your teacher ID)..."
            className="flex-1 px-3.5 py-2 text-sm bg-slate-900 border border-slate-700 text-white placeholder:text-slate-400 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <span className="text-xs text-slate-400 shrink-0">
            Any edit after approval automatically requires re-approval.
          </span>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Study Notes Review & Inline Edit */}
      {detail.notes && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                1. Generated Study Notes (v{detail.notes.version})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {detail.notes.sections.length} sections · {detail.notes.definitions.length}{' '}
                definitions · {detail.notes.sourceReferences.length} citations
              </p>
            </div>

            {!editingNotes ? (
              <button
                onClick={() => setEditingNotes(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Overview
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setEditingNotes(false)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveNotes}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Changes
                </button>
              </div>
            )}
          </div>

          {editingNotes ? (
            <textarea
              rows={4}
              value={draftOverview}
              onChange={(e) => setDraftOverview(e.target.value)}
              className="w-full p-3 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          ) : (
            <p className="text-sm text-slate-700 leading-relaxed">{detail.notes.overview}</p>
          )}

          <div className="grid md:grid-cols-2 gap-3 pt-2">
            {detail.notes.sections.slice(0, 4).map((s, i) => (
              <div key={i} className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/50">
                <div className="text-xs font-mono text-slate-500">
                  Pages {s.sourcePages.join(', ')}
                </div>
                <div className="text-sm font-semibold text-slate-900 mt-0.5">{s.title}</div>
                <p className="text-xs text-slate-600 mt-1 line-clamp-2">{s.summary}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Quiz Questions Inspection & Editing */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-display text-base font-semibold text-slate-900">
            2. Quiz Questions &amp; Verification Status ({detail.questions.length})
          </h3>
          <button
            onClick={() => onNavigate('accuracy')}
            className="text-xs font-semibold text-blue-600 hover:underline"
          >
            View Full RAG Evidence Report
          </button>
        </div>

        <div className="divide-y divide-slate-200">
          {detail.questions.map((q) => {
            const isEditing = editingQuestionId === q.id && draftQ !== null;
            return (
              <div key={q.id} className="p-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-slate-500">
                    <span className="font-mono font-semibold text-slate-800">Q{q.questionIndex}</span>
                    {' · '}
                    <span>{q.difficulty}</span>
                    {' · '}
                    <span>{q.topic}</span>
                    {' · '}
                    <span className={`font-semibold ${statusColorClass(q.verificationStatus)}`}>
                      {q.verificationStatus} ({Math.round(q.confidenceScore)}%)
                    </span>
                    {q.excludedFromApproved && (
                      <span className="ml-2 text-red-700 font-semibold">
                        · Excluded from Published Quiz
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    {!isEditing && (
                      <>
                        <button
                          onClick={() => handleRequestSingleRevision(q)}
                          disabled={revisingQuestionId === q.id}
                          className="text-xs font-medium text-violet-700 hover:text-violet-900 disabled:opacity-50"
                        >
                          {revisingQuestionId === q.id ? 'Revising with AI...' : 'AI Revise'}
                        </button>
                        <button
                          onClick={() => startEditQuestion(q)}
                          className="text-xs font-semibold text-blue-600 hover:text-blue-800"
                        >
                          Edit Question
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-3 pt-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Question Text
                      </label>
                      <textarea
                        rows={2}
                        value={draftQ.questionText}
                        onChange={(e) =>
                          setDraftQ({ ...draftQ, questionText: e.target.value })
                        }
                        className="w-full p-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Correct Answer
                        </label>
                        <input
                          type="text"
                          value={draftQ.correctAnswer}
                          onChange={(e) =>
                            setDraftQ({ ...draftQ, correctAnswer: e.target.value })
                          }
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Difficulty
                        </label>
                        <select
                          value={draftQ.difficulty}
                          onChange={(e) =>
                            setDraftQ({
                              ...draftQ,
                              difficulty: e.target.value as 'Easy' | 'Medium' | 'Hard',
                            })
                          }
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="Easy">Easy</option>
                          <option value="Medium">Medium</option>
                          <option value="Hard">Hard</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Explanation
                      </label>
                      <textarea
                        rows={2}
                        value={draftQ.explanation}
                        onChange={(e) =>
                          setDraftQ({ ...draftQ, explanation: e.target.value })
                        }
                        className="w-full p-2.5 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={draftQ.excludedFromApproved}
                        onChange={(e) =>
                          setDraftQ({ ...draftQ, excludedFromApproved: e.target.checked })
                        }
                      />
                      Exclude this question from the approved/published student quiz
                    </label>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        onClick={() => handleSaveQuestion(q.id)}
                        className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                      >
                        Save Question
                      </button>
                      <button
                        onClick={() => {
                          setEditingQuestionId(null);
                          setDraftQ(null);
                        }}
                        className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="text-sm font-semibold text-slate-900">{q.questionText}</div>
                    <div className="text-xs text-slate-700">
                      <span className="font-semibold text-emerald-800">Answer: </span>
                      {q.correctAnswer}
                    </div>
                    <div className="text-xs text-slate-600">{q.explanation}</div>
                    <div className="text-xs font-mono text-slate-500">
                      Citations: Page {q.pageNumbers.join(', ') || '1'}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Immutable Approval Audit Log */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <h3 className="font-display text-base font-semibold text-slate-900">
          3. Teacher Approval &amp; Governance Audit Trail
        </h3>
        {detail.approvals.length === 0 ? (
          <div className="text-xs text-slate-500 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            No teacher approval recorded yet. Unapproved packages cannot be published.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {detail.approvals.map((app) => (
              <div key={app.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <span className={`font-semibold ${statusColorClass(app.action)}`}>
                    {app.action}
                  </span>
                  {' · '}
                  <span className="text-slate-800 font-medium">{app.teacher_name}</span>
                  {app.comments && <span className="text-slate-600"> — {app.comments}</span>}
                </div>
                <span className="font-mono text-slate-400 tabular-nums">
                  {formatDateTime(app.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
