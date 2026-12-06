import React, { useEffect, useState } from 'react';
import { CheckCircle2, ClipboardCheck, Eye, EyeOff } from 'lucide-react';
import { apiFetch, statusColorClass } from '../lib/api';
import type { PackageDetailResponse, PageId, QuizQuestionItem } from '../types';

interface QuizPreviewPageProps {
  token: string;
  packageId: string | null;
  onNavigate: (page: PageId) => void;
}

const TYPE_LABELS: Record<QuizQuestionItem['questionType'], string> = {
  mcq: 'Multiple Choice',
  true_false: 'True / False',
  fill_blank: 'Fill in the Blank',
  short_answer: 'Short Answer',
};

export function QuizPreviewPage({ token, packageId, onNavigate }: QuizPreviewPageProps) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [difficultyFilter, setDifficultyFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [showAllAnswers, setShowAllAnswers] = useState(true);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!packageId) return;
    setLoading(true);
    setError(null);
    apiFetch<PackageDetailResponse>(`/api/packages/${packageId}`, { token })
      .then((d) => setDetail(d))
      .catch((err: any) => setError(err?.message || 'Failed to load quiz preview.'))
      .finally(() => setLoading(false));
  }, [packageId, token]);

  if (!packageId) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <ClipboardCheck className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">Select a study package</h2>
        <p className="mt-2 text-sm text-slate-600">
          Choose a generated package from the header dropdown to preview quiz questions, answers,
          and source citations.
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

  if (loading) return <div className="text-sm text-slate-500 py-8">Loading quiz questions...</div>;
  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        {error}
      </div>
    );
  }
  if (!detail || detail.questions.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <div className="text-sm font-semibold text-slate-800">
          Quiz questions have not been generated yet.
        </div>
        <button
          onClick={() => onNavigate('monitor')}
          className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          View Generation Monitor
        </button>
      </div>
    );
  }

  const filtered = detail.questions.filter((q) => {
    if (difficultyFilter !== 'All' && q.difficulty !== difficultyFilter) return false;
    if (statusFilter === 'Verified' && q.verificationStatus !== 'Verified') return false;
    if (
      statusFilter === 'Flagged' &&
      !['Unsupported', 'Rejected', 'Needs Revision'].includes(q.verificationStatus)
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Header + Filter Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="text-xs text-slate-500">
            {detail.package.document_title} · {detail.questions.length} total questions ·{' '}
            <span className={`font-semibold ${statusColorClass(detail.package.status)}`}>
              {detail.package.status}
            </span>
          </div>
          <h2 className="mt-1 font-display text-xl font-bold text-slate-900">
            {detail.quiz?.title || `${detail.package.title} — Quiz`}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {['All', 'Easy', 'Medium', 'Hard'].map((lvl) => (
              <button
                key={lvl}
                onClick={() => setDifficultyFilter(lvl)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  difficultyFilter === lvl
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {['All', 'Verified', 'Flagged'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <button
            onClick={() => setShowAllAnswers((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
          >
            {showAllAnswers ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {showAllAnswers ? 'Hide Answers' : 'Reveal Answers'}
          </button>
        </div>
      </div>

      {/* Question Cards */}
      <div className="space-y-4">
        {filtered.map((q) => {
          const picked = selectedAnswers[q.id] || '';
          return (
            <div key={q.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <div>
                  <span className="font-mono font-semibold text-slate-800">Q{q.questionIndex}</span>
                  {' · '}
                  <span>{TYPE_LABELS[q.questionType]}</span>
                  {' · '}
                  <span>{q.difficulty}</span>
                  {' · '}
                  <span>{q.topic}</span>
                </div>
                <div className="flex items-center gap-3 font-mono tabular-nums">
                  <span className={`font-semibold ${statusColorClass(q.verificationStatus)}`}>
                    {q.verificationStatus}
                  </span>
                  <span>Confidence: {Math.round(q.confidenceScore)}%</span>
                  {q.revisionCount > 0 && (
                    <span className="text-amber-700">Revised ×{q.revisionCount}</span>
                  )}
                  {q.excludedFromApproved && (
                    <span className="text-red-700 font-semibold">Excluded from Approved Quiz</span>
                  )}
                </div>
              </div>

              <h3 className="font-display text-base font-semibold text-slate-900 leading-snug">
                {q.questionText}
              </h3>

              {/* Interactive Options or Input */}
              {q.options && q.options.length > 0 ? (
                <div className="grid sm:grid-cols-2 gap-2.5">
                  {q.options.map((opt, idx) => {
                    const isCorrectOpt =
                      opt.trim().toLowerCase() === q.correctAnswer.trim().toLowerCase();
                    const isPicked = picked === opt;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setSelectedAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                        className={`p-3 rounded-lg border text-left text-sm transition-colors flex items-center justify-between gap-2 ${
                          showAllAnswers && isCorrectOpt
                            ? 'border-emerald-500 bg-emerald-50/60 text-emerald-950 font-medium'
                            : isPicked
                              ? 'border-blue-600 bg-blue-50/60 text-blue-950'
                              : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{opt}</span>
                        {showAllAnswers && isCorrectOpt && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <input
                  type="text"
                  value={picked}
                  onChange={(e) =>
                    setSelectedAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                  }
                  placeholder="Type your practice answer..."
                  className="w-full max-w-xl px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              )}

              {showAllAnswers && (
                <div className="pt-4 border-t border-slate-100 space-y-2 text-sm">
                  <div>
                    <span className="font-semibold text-emerald-800">Correct Answer: </span>
                    <span className="text-slate-900">{q.correctAnswer}</span>
                  </div>
                  <div className="text-slate-600 leading-relaxed">
                    <span className="font-semibold text-slate-800">Explanation: </span>
                    {q.explanation}
                  </div>
                  <div className="text-xs text-slate-500 pt-1">
                    <span className="font-mono">
                      Source Pages: {q.pageNumbers.length > 0 ? q.pageNumbers.join(', ') : '1'}
                    </span>
                    {q.supportingQuote && (
                      <span className="italic"> · &ldquo;{q.supportingQuote}&rdquo;</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
