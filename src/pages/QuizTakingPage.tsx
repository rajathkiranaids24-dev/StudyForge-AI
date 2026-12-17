import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Play,
  RotateCcw,
  Send,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PackageDetailResponse, PageId, QuizQuestionItem } from '../types';

interface QuizTakingPageProps {
  token: string;
  packageId: string | null;
  onNavigate: (page: PageId) => void;
}

interface EvaluatedQuestion {
  questionId: string;
  questionIndex: number;
  questionText: string;
  questionType: QuizQuestionItem['questionType'];
  topic: string;
  difficulty: string;
  userAnswer: string;
  correctAnswer: string;
  isCorrect: boolean;
  explanation: string;
  supportingQuote: string;
  pageNumbers: number[];
}

interface AttemptResult {
  attemptId: string;
  totalQuestions: number;
  correctAnswers: number;
  scorePercent: number;
  evaluated: EvaluatedQuestion[];
}

const TYPE_LABELS: Record<QuizQuestionItem['questionType'], string> = {
  mcq: 'Multiple Choice',
  true_false: 'True / False',
  fill_blank: 'Fill in the Blank',
  short_answer: 'Short Answer',
};

export function QuizTakingPage({ token, packageId, onNavigate }: QuizTakingPageProps) {
  const [detail, setDetail] = useState<PackageDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [started, setStarted] = useState(false);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<AttemptResult | null>(null);

  useEffect(() => {
    if (!packageId) return;
    setLoading(true);
    setError(null);
    setStarted(false);
    setCurrentIdx(0);
    setAnswers({});
    setResult(null);

    apiFetch<PackageDetailResponse>(`/api/packages/${packageId}?mode=take`, { token })
      .then((d) => setDetail(d))
      .catch((err: any) => setError(err?.message || 'Failed to load quiz.'))
      .finally(() => setLoading(false));
  }, [packageId, token]);

  async function handleSubmitQuiz() {
    if (!detail) return;
    setSubmitting(true);
    setError(null);
    try {
      const attempt = await apiFetch<AttemptResult>(
        `/api/library/${detail.package.id}/attempt`,
        {
          method: 'POST',
          token,
          body: { answers },
        }
      );
      setResult(attempt);
    } catch (err: any) {
      setError(err?.message || 'Failed to submit quiz.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleRetake() {
    setAnswers({});
    setResult(null);
    setCurrentIdx(0);
    setStarted(true);
  }

  if (!packageId) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center max-w-xl mx-auto">
        <ClipboardCheck className="w-10 h-10 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">Select a quiz to take</h2>
        <p className="mt-2 text-sm text-slate-600">
          Choose a study package from the top dropdown or open a published quiz from My Library.
        </p>
        <button
          onClick={() => onNavigate('library')}
          className="mt-5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
        >
          Browse Published Library
        </button>
      </div>
    );
  }

  if (loading) {
    return <div className="text-sm text-slate-500 py-8">Loading quiz questions...</div>;
  }

  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        {error}
      </div>
    );
  }

  if (!detail) return null;

  const verifiedQuestions = detail.questions.filter(
    (q) => q.verificationStatus === 'Verified' && !q.excludedFromApproved
  );

  if (verifiedQuestions.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-xl mx-auto">
        <ClipboardCheck className="w-9 h-9 text-slate-300 mx-auto mb-3" />
        <h2 className="font-display text-lg font-bold text-slate-900">
          No verified questions available yet
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Questions must pass Accuracy Reviewer verification before they can be taken in a graded quiz.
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

  // 1. QUIZ RESULTS SCREEN
  if (result) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="bg-[#0B1221] text-white rounded-xl p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div>
            <div className="text-xs font-mono text-blue-300">Quiz Results &amp; Evidence Review</div>
            <h2 className="mt-1 font-display text-2xl font-bold">{detail.package.title}</h2>
            <div className="mt-3 flex flex-wrap items-center gap-6">
              <div>
                <div className="text-xs text-slate-400">Final Score</div>
                <div className="font-mono text-3xl font-bold text-emerald-400 tabular-nums">
                  {result.scorePercent}%
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Correct Answers</div>
                <div className="font-mono text-2xl font-semibold text-white tabular-nums">
                  {result.correctAnswers} / {result.totalQuestions}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={handleRetake}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg"
            >
              <RotateCcw className="w-4 h-4" />
              Retake Quiz
            </button>
            <button
              onClick={() => onNavigate('notes')}
              className="px-4 py-2.5 text-xs font-semibold text-slate-200 border border-slate-700 hover:border-slate-500 rounded-lg"
            >
              Review Study Notes
            </button>
          </div>
        </div>

        <div className="space-y-4">
          {result.evaluated.map((item, idx) => (
            <div
              key={item.questionId}
              className={`bg-white border rounded-xl p-6 space-y-3 ${
                item.isCorrect ? 'border-emerald-200' : 'border-red-200'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono font-semibold text-slate-700">
                  Question {idx + 1} · {TYPE_LABELS[item.questionType]} · {item.difficulty} ·{' '}
                  {item.topic}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    item.isCorrect ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {item.isCorrect ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : (
                    <XCircle className="w-4 h-4" />
                  )}
                  {item.isCorrect ? 'Correct' : 'Incorrect'}
                </span>
              </div>

              <h3 className="font-display text-base font-semibold text-slate-900">
                {item.questionText}
              </h3>

              <div className="grid sm:grid-cols-2 gap-3 text-sm pt-1">
                <div
                  className={`p-3 rounded-lg border ${
                    item.isCorrect
                      ? 'bg-emerald-50/50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50/50 border-red-200 text-red-900'
                  }`}
                >
                  <div className="text-xs font-semibold opacity-75">Your Answer</div>
                  <div className="mt-0.5 font-medium">
                    {item.userAnswer || <span className="italic opacity-60">No answer selected</span>}
                  </div>
                </div>

                <div className="p-3 rounded-lg border bg-emerald-50/40 border-emerald-200 text-emerald-950">
                  <div className="text-xs font-semibold text-emerald-800">Correct Answer</div>
                  <div className="mt-0.5 font-medium">{item.correctAnswer}</div>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 text-sm space-y-1.5">
                <div className="text-slate-700 leading-relaxed">
                  <span className="font-semibold text-slate-900">Explanation: </span>
                  {item.explanation}
                </div>
                <div className="text-xs text-slate-500">
                  <span className="font-mono font-medium">
                    Source: {detail.package.document_title} · Page{' '}
                    {item.pageNumbers.length > 0 ? item.pageNumbers.join(', ') : '1'}
                  </span>
                  {item.supportingQuote && (
                    <span className="italic"> · &ldquo;{item.supportingQuote}&rdquo;</span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 2. QUIZ START SCREEN
  if (!started) {
    return (
      <div className="max-w-2xl mx-auto bg-white border border-slate-200 rounded-xl p-8 space-y-6">
        <div>
          <div className="text-xs font-mono text-blue-700 font-semibold">
            Course-Grounded Assessment · {detail.package.subject_area}
          </div>
          <h2 className="mt-2 font-display text-2xl font-bold text-slate-900">
            {detail.quiz?.title || `${detail.package.title} — Quiz`}
          </h2>
          <p className="mt-2 text-sm text-slate-600">
            Source Material: <span className="font-medium text-slate-800">{detail.package.document_title}</span>
          </p>
        </div>

        <div className="grid grid-cols-3 gap-4 pt-4 border-t border-slate-200 text-center">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <div className="text-xs text-slate-500">Questions</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {verifiedQuestions.length}
            </div>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <div className="text-xs text-slate-500">Difficulty</div>
            <div className="mt-1 font-mono text-lg font-bold text-slate-900">
              {detail.quiz?.difficulty || 'Mixed'}
            </div>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <div className="text-xs text-slate-500">Grading</div>
            <div className="mt-1 font-mono text-sm font-semibold text-emerald-700">
              Instant Review
            </div>
          </div>
        </div>

        <div className="text-xs text-slate-500 leading-relaxed">
          Correct answers and source explanations remain hidden during the quiz and are revealed after
          you submit your completed attempt.
        </div>

        <div className="flex items-center justify-between pt-2">
          <button
            onClick={() => onNavigate('library')}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900"
          >
            Back to Library
          </button>
          <button
            onClick={() => setStarted(true)}
            className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
          >
            <Play className="w-4 h-4" />
            Start Quiz
          </button>
        </div>
      </div>
    );
  }

  // 3. ONE-QUESTION-AT-A-TIME QUIZ TAKING INTERFACE
  const q = verifiedQuestions[currentIdx];
  const answeredCount = verifiedQuestions.filter((item) => Boolean((answers[item.id] || '').trim())).length;
  const progressPct = Math.round(((currentIdx + 1) / verifiedQuestions.length) * 100);
  const currentAnswer = answers[q.id] || '';

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Progress Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-900">{detail.package.title}</span>
          <span className="font-mono text-slate-600 tabular-nums">
            Question {currentIdx + 1} of {verifiedQuestions.length} · Answered {answeredCount}/
            {verifiedQuestions.length}
          </span>
        </div>

        <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-600 transition-all duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Question Jump Strip */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {verifiedQuestions.map((item, idx) => {
            const isAnswered = Boolean((answers[item.id] || '').trim());
            const isCurrent = idx === currentIdx;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setCurrentIdx(idx)}
                className={`w-8 h-8 rounded-lg font-mono text-xs font-semibold border transition-colors ${
                  isCurrent
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : isAnswered
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
      </div>

      {/* Single Question Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span className="font-mono font-semibold text-slate-700">
            Q{currentIdx + 1} · {TYPE_LABELS[q.questionType]} · {q.difficulty}
          </span>
          <span>Topic: {q.topic}</span>
        </div>

        <h3 className="font-display text-lg font-bold text-slate-900 leading-snug">
          {q.questionText}
        </h3>

        {q.options && q.options.length > 0 ? (
          <div className="space-y-2.5">
            {q.options.map((opt, optIdx) => {
              const selected = currentAnswer === opt;
              return (
                <label
                  key={optIdx}
                  className={`flex items-center gap-3.5 p-4 rounded-xl border cursor-pointer text-sm transition-colors ${
                    selected
                      ? 'border-blue-600 bg-blue-50/70 text-blue-950 font-medium'
                      : 'border-slate-200 hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <input
                    type="radio"
                    name={`question-${q.id}`}
                    value={opt}
                    checked={selected}
                    onChange={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                    className="accent-blue-600 w-4 h-4 shrink-0"
                  />
                  <span>{opt}</span>
                </label>
              );
            })}
          </div>
        ) : q.questionType === 'short_answer' ? (
          <textarea
            rows={4}
            value={currentAnswer}
            onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
            placeholder="Write a concise answer grounded in the course material..."
            className="w-full px-4 py-3 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        ) : (
          <input
            type="text"
            value={currentAnswer}
            onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
            placeholder="Type the exact missing term..."
            className="w-full px-4 py-3 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        )}

        {/* Navigation Footer */}
        <div className="pt-5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={currentIdx === 0}
            onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-50 disabled:opacity-40 rounded-lg"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Previous
          </button>

          <div className="flex items-center gap-3">
            {currentIdx < verifiedQuestions.length - 1 ? (
              <button
                type="button"
                onClick={() => setCurrentIdx((i) => Math.min(verifiedQuestions.length - 1, i + 1))}
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
              >
                Next
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmitQuiz}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-lg"
              >
                <Send className="w-3.5 h-3.5" />
                {submitting ? 'Submitting Quiz...' : 'Submit Quiz'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
