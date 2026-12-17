import React, { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3 } from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api';

interface AnalyticsPayload {
  totals: {
    documents: number;
    chunks: number;
    packages: number;
    published: number;
    questions: number;
    verifiedQuestions: number;
    revisedQuestions: number;
    unsupportedQuestions: number;
    a2aCalls: number;
    avgA2aLatencyMs: number;
    quizAttempts: number;
    avgQuizScore: number;
  };
  statusDistribution: Array<{ status: string; count: number }>;
  difficultyDistribution: Array<{ difficulty: string; total: number; verified: number }>;
  recentPackages: Array<{
    id: string;
    title: string;
    status: string;
    created_at: string;
    total_questions: number;
    verified: number;
    revised: number;
    unsupported: number;
  }>;
  recentAttempts: Array<{
    id: string;
    score_percent: number;
    correct_answers: number;
    total_questions: number;
    created_at: string;
    package_title: string;
    student_name: string;
  }>;
}

const PIE_COLORS = ['#2563EB', '#6D28D9', '#16A34A', '#D97706', '#DC2626', '#475569'];

export function AnalyticsPage({ token }: { token: string }) {
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiFetch<AnalyticsPayload>('/api/analytics', { token })
      .then((res) => setData(res))
      .catch((err: any) => setError(err?.message || 'Failed to load analytics.'))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) return <div className="text-sm text-slate-500 py-8">Loading platform analytics...</div>;
  if (error) {
    return (
      <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
        {error}
      </div>
    );
  }
  if (!data) return null;

  const { totals } = data;
  const accuracyRate =
    totals.questions > 0 ? Math.round((totals.verifiedQuestions / totals.questions) * 100) : 0;

  return (
    <div className="space-y-8">
      <div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          Generation &amp; Quiz Performance Analytics
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Real-time SQLite metrics across RAG document indexing, agent accuracy verification, A2A
          specialist latency, and student quiz outcomes.
        </p>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Verification Accuracy Rate</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {totals.questions > 0 ? `${accuracyRate}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {totals.verifiedQuestions} verified · {totals.revisedQuestions} revised ·{' '}
            {totals.unsupportedQuestions} excluded
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">A2A Specialist Consultations</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-violet-700 tabular-nums">
            {totals.a2aCalls}
          </div>
          <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            Avg latency: {totals.avgA2aLatencyMs}ms
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Published Study Packages</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-blue-700 tabular-nums">
            {totals.published} / {totals.packages}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            {totals.documents} docs · {totals.chunks} RAG chunks
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs text-slate-500">Mean Student Quiz Score</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {totals.quizAttempts > 0 ? `${totals.avgQuizScore}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            Across {totals.quizAttempts} graded attempts
          </div>
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Question Verification by Difficulty
          </h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-5">
            Comparison of total generated questions versus RAG-verified questions per tier.
          </p>

          {data.difficultyDistribution.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-slate-400 text-xs">
              <BarChart3 className="w-8 h-8 mb-2 text-slate-300" />
              Generate a study package to populate difficulty analytics.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.difficultyDistribution}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="difficulty" tick={{ fontSize: 12, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#475569' }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="total" name="Generated" fill="#2563EB" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="verified" name="Verified" fill="#16A34A" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Workflow Approval Status Breakdown
          </h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-5">
            Distribution of study packages across lifecycle governance gates.
          </p>

          {data.statusDistribution.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-xs text-slate-400">
              No package history recorded yet.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.statusDistribution}
                    dataKey="count"
                    nameKey="status"
                    cx="50%"
                    cy="50%"
                    innerRadius={52}
                    outerRadius={84}
                    paddingAngle={3}
                  >
                    {data.statusDistribution.map((_entry, index) => (
                      <Cell key={index} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Recent Graded Quiz Attempts */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Recent Graded Quiz Attempts
          </h3>
        </div>
        {data.recentAttempts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No graded quiz attempts yet. Publish a study package and take a quiz in My Library to
            record student performance.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Learner</th>
                  <th className="py-3 px-4">Study Package</th>
                  <th className="py-3 px-4 text-right">Correct</th>
                  <th className="py-3 px-4 text-right">Score</th>
                  <th className="py-3 px-5 text-right">Completed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {data.recentAttempts.map((att) => (
                  <tr key={att.id}>
                    <td className="py-3 px-5 font-medium text-slate-900">{att.student_name}</td>
                    <td className="py-3 px-4 text-slate-700">{att.package_title}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {att.correct_answers}/{att.total_questions}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-emerald-700 tabular-nums">
                      {att.score_percent}%
                    </td>
                    <td className="py-3 px-5 text-right font-mono text-xs text-slate-500 tabular-nums">
                      {formatDateTime(att.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
