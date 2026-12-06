import React, { useState } from 'react';
import { ArrowLeft, GraduationCap, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { User, UserRole } from '../types';

interface AuthPageProps {
  onSuccess: (token: string, user: User) => void;
  onBack: () => void;
}

export function AuthPage({ onSuccess, onBack }: AuthPageProps) {
  const [mode, setMode] = useState<'register' | 'login'>('register');
  const [role, setRole] = useState<UserRole>('teacher');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [institution, setInstitution] = useState('StudyForge University');
  const [department, setDepartment] = useState('Computer Science & Engineering');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        mode === 'register'
          ? { email, password, fullName, role, institution, department }
          : { email, password };

      const data = await apiFetch<{ token: string; user: User }>(endpoint, {
        method: 'POST',
        body,
      });
      onSuccess(data.token, data.user);
    } catch (err: any) {
      setError(err?.message || 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#0B1221] flex flex-col lg:flex-row">
      {/* Left Narrative Panel */}
      <div className="lg:w-5/12 p-8 lg:p-14 flex flex-col justify-between text-white border-b lg:border-b-0 lg:border-r border-slate-800">
        <div>
          <button
            onClick={onBack}
            className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to overview
          </button>

          <div className="mt-12">
            <div className="font-display text-2xl font-bold tracking-tight text-white">
              StudyForge AI
            </div>
            <h1 className="mt-6 font-display text-3xl font-bold tracking-tight leading-tight text-balance">
              Role-based access for educators and learners.
            </h1>
            <p className="mt-4 text-sm text-slate-300 leading-relaxed max-w-md">
              Teachers upload course materials, configure multi-agent RAG generation, inspect A2A
              verification reports, and approve final study packages. Students access published,
              faculty-verified notes and graded quizzes in My Library.
            </p>
          </div>
        </div>

        <div className="mt-10 pt-8 border-t border-slate-800 space-y-4 text-sm text-slate-300">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium text-white">Teacher Role</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Full control over uploads, agent workflows, accuracy audits, edits, and publishing.
              </div>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <GraduationCap className="w-5 h-5 text-violet-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium text-white">Student Role</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Read-only access to published study notes, practice quizzes, and personal analytics.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Form Panel */}
      <div className="flex-1 bg-slate-50 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                mode === 'register'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors ${
                mode === 'login'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
          </div>

          <h2 className="font-display text-xl font-bold text-slate-900">
            {mode === 'register' ? 'Register your StudyForge workspace' : 'Sign in to StudyForge AI'}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            {mode === 'register'
              ? 'Choose Teacher to test the full upload, multi-agent, and approval pipeline.'
              : 'Enter your registered email and password.'}
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Account Role
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setRole('teacher')}
                      className={`px-3 py-2.5 rounded-lg border text-sm font-medium text-left transition-colors ${
                        role === 'teacher'
                          ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                          : 'border-slate-200 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      Teacher / Faculty
                    </button>
                    <button
                      type="button"
                      onClick={() => setRole('student')}
                      className={`px-3 py-2.5 rounded-lg border text-sm font-medium text-left transition-colors ${
                        role === 'student'
                          ? 'border-blue-600 bg-blue-50/70 text-blue-900'
                          : 'border-slate-200 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      Student
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="fullName" className="block text-xs font-semibold text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    id="fullName"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Dr. Elena Vance"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </>
            )}

            <div>
              <label htmlFor="email" className="block text-xs font-semibold text-slate-700 mb-1">
                Email Address
              </label>
              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="faculty@university.edu"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-xs font-semibold text-slate-700 mb-1">
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {mode === 'register' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="institution" className="block text-xs font-semibold text-slate-700 mb-1">
                    Institution
                  </label>
                  <input
                    id="institution"
                    type="text"
                    value={institution}
                    onChange={(e) => setInstitution(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="department" className="block text-xs font-semibold text-slate-700 mb-1">
                    {role === 'teacher' ? 'Department' : 'Program'}
                  </label>
                  <input
                    id="department"
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors"
            >
              {loading
                ? 'Authenticating...'
                : mode === 'register'
                  ? `Create ${role === 'teacher' ? 'Teacher' : 'Student'} Account`
                  : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
