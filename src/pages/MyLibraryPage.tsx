import React, { useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, ClipboardCheck, Library, Search, XCircle } from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api';
import type { PackageDetailResponse, PageId } from '../types';

interface PublishedPackageRow {
  id: string;
  package_id: string;
  document_id: string;
  title: string;
  subject_area: string;
  document_title: string;
  file_type: string;
  page_count: number;
  approved_by_name: string;
  verified_question_count: number;
  attempt_count: number;
  avg_score: number | null;
  published_at: string;
}

interface MyLibraryPageProps {
  token: string;
  onOpenPackage: (packageId: string, page: PageId) => void;
}

export function MyLibraryPage({ token, onOpenPackage }: MyLibraryPageProps) {
  const [items, setItems] = useState<PublishedPackageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Interactive Graded Quiz Mode
  const [takingQuizPkg, setTakingQuizPkg] = useState<PackageDetailResponse | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [attemptResult, setAttemptResult] = useState<{
    totalQuestions: number;
    correctAnswers: number;
    scorePercent: number;
    evaluated: Array<{
      questionId: string;
      userAnswer: string;
      correctAnswer: string;
      isCorrect: boolean;
    }>;
  } | null>(null);

  async function loadLibrary() {
    setLoading(true);
    try {
      const data = await apiFetch<{ packages: PublishedPackageRow[] }>('/api/library', { token });
      setItems(data.packages);
    } catch (err: any) {
      setError(err?.message || 'Failed to load published library.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadLibrary();
  }, [token]);

  async function startGradedQuiz(packageId: string) {
    setError(null);
    setAttemptResult(null);
    setAnswers({});
    try {
      const detail = await apiFetch<PackageDetailResponse>(`/api/packages/${packageId}`, { token });
      setTakingQuizPkg(detail);
    } catch (err: any) {
      setError(err?.message || 'Failed to open quiz.');
    }
  }

  async function submitQuizAttempt(e: React.FormEvent) {
    e.preventDefault();
    if (!takingQuizPkg) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await apiFetch<NonNullable<typeof attemptResult>>(
        `/api/library/${takingQuizPkg.package.id}/attempt`,
        {
          method: 'POST',
          token,
          body: { answers },
        }
      );
      setAttemptResult(result);
      await loadLibrary();
    } catch (err: any) {
      setError(err?.message || 'Could not grade quiz.');
    } finally {
      setSubmitting(false);
    }
  }

  if (takingQuizPkg) {
    const verifiedQuestions = takingQuizPkg.questions.filter(
      (q) => q.verificationStatus === 'Verified' && !q.excludedFromApproved
    );

    return (
      <div className="max-w-3xl space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-xs text-slate-500">
              Teacher-Approved Assessment · {verifiedQuestions.length} verified questions
            </div>
            <h2 className="font-display text-2xl font-bold text-slate-900">
              {takingQuizPkg.package.title}
            </h2>
          </div>
          <button
            onClick={() => {
              setTakingQuizPkg(null);
              setAttemptResult(null);
            }}
            className="px-3.5 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg"
          >
            Back to Library
          </button>
        </div>

        {attemptResult && (
          <div className="bg-[#0B1221] text-white rounded-xl p-6 flex items-center justify-between gap-4">
            <div>
              <div className="text-xs text-blue-300 font-mono">Quiz Attempt Recorded</div>
              <div className="mt-1 font-display text-2xl font-bold tabular-nums">
                Score: {attemptResult.scorePercent}% ({attemptResult.correctAnswers}/
                {attemptResult.totalQuestions} correct)
              </div>
              <div className="text-xs text-slate-300 mt-1">
                Your performance has been logged to Analytics. Review explanations below.
              </div>
            </div>
            <button
              onClick={() => {
                setAttemptResult(null);
                setAnswers({});
              }}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg whitespace-nowrap"
            >
              Retake Quiz
            </button>
          </div>
        )}

        <form onSubmit={submitQuizAttempt} className="space-y-4">
          {verifiedQuestions.map((q, idx) => {
            const evalRow = attemptResult?.evaluated.find((e) => e.questionId === q.id);
            return (
              <div key={q.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-mono font-semibold text-slate-800">
                    Question {idx + 1} · {q.difficulty} · {q.topic}
                  </span>
                  {evalRow && (
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        evalRow.isCorrect ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {evalRow.isCorrect ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <XCircle className="w-4 h-4" />
                      )}
                      {evalRow.isCorrect ? 'Correct' : 'Incorrect'}
                    </span>
                  )}
                </div>

                <div className="font-display text-base font-semibold text-slate-900">
                  {q.questionText}
                </div>

                {q.options && q.options.length > 0 ? (
                  <div className="space-y-2">
                    {q.options.map((opt, optIdx) => (
                      <label
                        key={optIdx}
                        className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer text-sm transition-colors ${
                          answers[q.id] === opt
                            ? 'border-blue-600 bg-blue-50/60 text-blue-950 font-medium'
                            : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                        }`}
                      >
                        <input
                          type="radio"
                          name={q.id}
                          value={opt}
                          disabled={Boolean(attemptResult)}
                          checked={answers[q.id] === opt}
                          onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                          className="accent-blue-600"
                        />
                        <span>{opt}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <input
                    type="text"
                    disabled={Boolean(attemptResult)}
                    value={answers[q.id] || ''}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                    placeholder="Enter your answer..."
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                )}

                {evalRow && (
                  <div className="pt-3 border-t border-slate-100 text-xs space-y-1">
                    <div className="text-emerald-800 font-semibold">
                      Expected Answer: {q.correctAnswer}
                    </div>
                    <div className="text-slate-600">{q.explanation}</div>
                    <div className="font-mono text-slate-400">
                      Source Pages: {q.pageNumbers.join(', ') || '1'}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {!attemptResult && (
            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg"
            >
              {submitting ? 'Grading Quiz...' : 'Submit Answers & Grade'}
            </button>
          )}
        </form>
      </div>
    );
  }

  const filtered = items.filter(
    (item) =>
      item.title.toLowerCase().includes(search.toLowerCase()) ||
      item.subject_area.toLowerCase().includes(search.toLowerCase()) ||
      item.document_title.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            My Library — Approved Study Packages
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Only study packages verified by Accuracy Reviewer and explicitly approved and published
            by a teacher appear here.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by title or subject..."
            className="w-full pl-9 pr-3.5 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500 py-8">Loading published library...</div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
          <Library className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <h3 className="font-display text-base font-bold text-slate-900">
            No published study packages yet
          </h3>
          <p className="mt-2 text-sm text-slate-600">
            Once a teacher approves and publishes a generated study package in the Teacher Approval
            Dashboard, it becomes available here for reading and graded quiz attempts.
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5"
            >
              <div>
                <div className="text-xs text-slate-500">
                  {item.subject_area} · Approved by {item.approved_by_name}
                </div>
                <h3 className="mt-1.5 font-display text-lg font-bold text-slate-900 leading-snug">
                  {item.title}
                </h3>
                <div className="mt-2 text-xs text-slate-500">
                  Source: {item.document_title} ({item.page_count} pages)
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="text-slate-500">Verified Quiz Items</div>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                      {item.verified_question_count}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Avg. Quiz Score</div>
                    <div className="font-mono font-semibold text-emerald-700 tabular-nums mt-0.5">
                      {item.avg_score !== null ? `${item.avg_score}% (${item.attempt_count})` : 'No attempts'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="text-[11px] font-mono text-slate-400">
                  Published {formatDateTime(item.published_at)}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={() => onOpenPackage(item.package_id, 'notes')}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    Read Notes
                  </button>
                  <button
                    onClick={() => startGradedQuiz(item.package_id)}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" />
                    Take Quiz
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
