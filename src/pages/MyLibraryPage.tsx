import React, { useEffect, useState } from 'react';
import { BookOpen, ClipboardCheck, Library, Search } from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api';
import type { PageId } from '../types';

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
            Published Course Library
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
                    onClick={() => onOpenPackage(item.package_id, 'take-quiz')}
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
