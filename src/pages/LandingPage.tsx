import React, { useState } from 'react';
import { ArrowRight, BookOpen, CheckCircle2, Layers, Network, ShieldCheck, Workflow } from 'lucide-react';

interface LandingPageProps {
  onGetStarted: () => void;
  onSignIn: () => void;
}

const HERO_IMG = '/src/assets/images/hero_studyforge_architecture_1796495250458.jpg';
const TEACHER_IMG = '/src/assets/images/teacher_review_workspace_1796495252483.jpg';

export function LandingPage({ onGetStarted, onSignIn }: LandingPageProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [teacherImgFailed, setTeacherImgFailed] = useState(false);

  return (
    <div className="min-h-screen bg-white text-slate-900">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 bg-[#0B1221]/95 backdrop-blur border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            StudyForge AI
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300">
            <a href="#agents" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Multi-Agent System
            </a>
            <a href="#rag-a2a" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              RAG &amp; A2A Protocol
            </a>
            <a href="#workflow" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              n8n Automation
            </a>
            <a href="#governance" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Teacher Approval
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              onClick={onSignIn}
              className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Open Workspace
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section — Deep Navy Canvas */}
      <section id="top" className="bg-[#0B1221] text-white border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-6 py-20 lg:py-24">
          <div className="grid lg:grid-cols-12 gap-12 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-sm font-medium text-blue-400 mb-4">
                Multi-Agent Educational Intelligence · RAG · A2A · n8n
              </p>
              <h1 className="font-display text-4xl lg:text-5xl font-bold tracking-tight leading-[1.12] text-balance text-white">
                Course-grounded study notes and verified quizzes, approved by educators.
              </h1>
              <p className="mt-6 text-base lg:text-lg text-slate-300 leading-relaxed max-w-xl">
                StudyForge AI pairs three independent Gemini agents with semantic retrieval, an external
                A2A Subject Matter Expert service, n8n workflow orchestration, and mandatory teacher
                sign-off so zero unsupported questions ever reach students.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  onClick={onGetStarted}
                  className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                >
                  Start Building Study Materials
                  <ArrowRight className="w-4 h-4" />
                </button>
                <a
                  href="#agents"
                  className="inline-flex items-center px-5 py-3 text-sm font-medium text-slate-200 border border-slate-700 hover:border-slate-500 rounded-lg transition-colors whitespace-nowrap"
                >
                  Explore Architecture
                </a>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[300px] rounded-xl overflow-hidden border border-slate-800 bg-slate-900">
                {!heroImgFailed ? (
                  <img
                    src={HERO_IMG}
                    alt="Illuminated academic manuscripts and structured knowledge layers on a dark navy desk"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 bg-gradient-to-br from-[#0F172A] via-[#172554] to-[#2E1065] text-center">
                    <Layers className="w-10 h-10 text-blue-400 mb-3" />
                    <div className="font-display font-semibold text-white">
                      Multi-Agent Knowledge Pipeline
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Full-width Architectural Proof Strip below Hero Split */}
          <div className="mt-16 pt-10 border-t border-slate-800/90 grid grid-cols-2 lg:grid-cols-4 gap-8">
            <div>
              <div className="font-mono text-2xl font-semibold text-white tabular-nums">3 + 1</div>
              <div className="mt-1 text-sm text-slate-400">
                Specialized Agents plus External A2A Specialist Service
              </div>
            </div>
            <div>
              <div className="font-mono text-2xl font-semibold text-white tabular-nums">4 Formats</div>
              <div className="mt-1 text-sm text-slate-400">
                PDF, DOCX, PPTX &amp; TXT chunked with Gemini Embeddings
              </div>
            </div>
            <div>
              <div className="font-mono text-2xl font-semibold text-white tabular-nums">100% Cited</div>
              <div className="mt-1 text-sm text-slate-400">
                Every note and quiz item anchored to document page numbers
              </div>
            </div>
            <div>
              <div className="font-mono text-2xl font-semibold text-white tabular-nums">Mandatory HITL</div>
              <div className="mt-1 text-sm text-slate-400">
                Teacher approval gate required before library publication
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 1: Three Independent Specialized Agents */}
      <section id="agents" className="py-20 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-blue-600 mb-2">Multi-Agent Core</p>
            <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900 text-balance">
              Three independent agents separated by responsibility
            </h2>
            <p className="mt-3 text-base text-slate-600 leading-relaxed">
              Instead of a single unconstrained prompt, StudyForge divides analysis, question authoring,
              and evidence auditing across dedicated services that cross-examine each other.
            </p>
          </div>

          <div className="mt-12 grid md:grid-cols-3 gap-8">
            <div className="p-7 rounded-xl border border-slate-200 bg-white">
              <div className="text-xs font-mono text-slate-500 mb-3">01 · Content Analyst</div>
              <h3 className="font-display text-lg font-semibold text-slate-900">
                Structured Course Extraction
              </h3>
              <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                Retrieves indexed chunks via RAG to synthesize chapter summaries, key definitions,
                formulas, and high-priority exam topics with exact document page citations.
              </p>
            </div>

            <div className="p-7 rounded-xl border border-slate-200 bg-white">
              <div className="text-xs font-mono text-slate-500 mb-3">02 · Quiz Creator</div>
              <h3 className="font-display text-lg font-semibold text-slate-900">
                Multi-Format Grounded Assessments
              </h3>
              <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                Authors MCQs, true/false, fill-in-the-blank, and short-answer items across Easy,
                Medium, and Hard levels, pairing each answer with supporting quotes and explanations.
              </p>
            </div>

            <div className="p-7 rounded-xl border border-slate-200 bg-white">
              <div className="text-xs font-mono text-slate-500 mb-3">03 · Accuracy Reviewer</div>
              <h3 className="font-display text-lg font-semibold text-slate-900">
                Verification &amp; Automated Revision Loop
              </h3>
              <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                Independently queries the vector store to verify every claim, flags ambiguity or
                duplicates, routes revisions back to Quiz Creator, and excludes unsupported items.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: RAG + A2A Specialist + n8n Automation */}
      <section id="rag-a2a" className="py-20 bg-slate-50 border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 grid lg:grid-cols-2 gap-12 items-start">
          <div>
            <p className="text-sm font-semibold text-violet-700 mb-2">A2A Specialist Protocol</p>
            <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900 text-balance">
              Real HTTP Agent-to-Agent specialist verification
            </h2>
            <p className="mt-4 text-base text-slate-600 leading-relaxed">
              Complex or borderline technical questions are routed by the Accuracy Reviewer over the
              A2A protocol to an independent Subject Matter Expert HTTP service exposing its own
              Agent Card and JSON-RPC 2.0 endpoint.
            </p>

            <div className="mt-8 space-y-5 border-t border-slate-200 pt-6">
              <div className="flex items-start gap-4">
                <Network className="w-5 h-5 text-violet-700 mt-0.5 shrink-0" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    Live Discovery via /.well-known/agent.json
                  </div>
                  <p className="text-sm text-slate-600 mt-1">
                    Capabilities, protocol version, and task endpoints are discovered dynamically before
                    every specialist consultation and logged with latency telemetry.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-4">
                <BookOpen className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    Uploaded Material Remains Primary Source of Truth
                  </div>
                  <p className="text-sm text-slate-600 mt-1">
                    The specialist clarifies technical concepts and terminology without ever overriding
                    the instructor&apos;s uploaded course documents.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div id="workflow" className="p-8 rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center gap-2 text-sm font-semibold text-blue-700 mb-2">
              <Workflow className="w-4 h-4" />
              n8n Workflow Orchestration
            </div>
            <h3 className="font-display text-xl font-bold text-slate-900">
              End-to-end automated pipeline with approval pause
            </h3>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Every generation job triggers an n8n-compatible webhook flow tracking execution IDs,
              step callbacks, revision retries, and human approval gates. Export the full JSON workflow
              directly from the dashboard.
            </p>

            <ol className="mt-6 space-y-3 text-sm text-slate-700 border-t border-slate-200 pt-5">
              <li className="flex items-center justify-between py-1">
                <span>1. Webhook Trigger &amp; Document RAG Index Check</span>
                <span className="font-mono text-xs text-slate-500">Webhook</span>
              </li>
              <li className="flex items-center justify-between py-1 border-t border-slate-100">
                <span>2. Content Analyst Extraction</span>
                <span className="font-mono text-xs text-slate-500">HTTP Request</span>
              </li>
              <li className="flex items-center justify-between py-1 border-t border-slate-100">
                <span>3. Quiz Creator Generation</span>
                <span className="font-mono text-xs text-slate-500">HTTP Request</span>
              </li>
              <li className="flex items-center justify-between py-1 border-t border-slate-100">
                <span>4. Accuracy Reviewer &amp; A2A Specialist Loop</span>
                <span className="font-mono text-xs text-slate-500">IF / Switch</span>
              </li>
              <li className="flex items-center justify-between py-1 border-t border-slate-100">
                <span>5. Teacher Approval Callback &amp; Library Publish</span>
                <span className="font-mono text-xs text-slate-500">Wait / DB</span>
              </li>
            </ol>
          </div>
        </div>
      </section>

      {/* Section 3: Human-in-the-Loop Teacher Governance */}
      <section id="governance" className="py-20 bg-white">
        <div className="max-w-7xl mx-auto px-6 grid lg:grid-cols-12 gap-12 items-stretch">
          <div className="lg:col-span-5">
            <div className="h-full min-h-[280px] rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
              {!teacherImgFailed ? (
                <img
                  src={TEACHER_IMG}
                  alt="University faculty instructor reviewing printed academic syllabi and course materials"
                  referrerPolicy="no-referrer"
                  onError={() => setTeacherImgFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 bg-slate-900 text-white">
                  <ShieldCheck className="w-10 h-10 text-blue-400 mb-3" />
                  <div className="font-display font-semibold">Faculty Governance Workbench</div>
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-7 flex flex-col justify-center">
            <p className="text-sm font-semibold text-blue-600 mb-2">Human-in-the-Loop Authority</p>
            <h2 className="font-display text-3xl font-bold tracking-tight text-slate-900 text-balance">
              Faculty retain final authority over every study package
            </h2>
            <p className="mt-4 text-base text-slate-600 leading-relaxed">
              Unreviewed AI outputs are never published to students. Teachers inspect source passages,
              verification confidence, A2A specialist notes, and revision diffs before approving or
              requesting targeted rewrites.
            </p>

            <div className="mt-7 grid sm:grid-cols-2 gap-4">
              {[
                'Inline editing for study notes and quiz items',
                'Automatic approval invalidation after post-approval edits',
                'Explicit exclusion of unsupported or rejected questions',
                'Immutable audit log of reviewer ID, decision, and timestamp',
              ].map((item) => (
                <div key={item} className="flex items-start gap-2.5 text-sm text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  <span>{item}</span>
                </div>
              ))}
            </div>

            <div className="mt-8">
              <button
                onClick={onGetStarted}
                className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-[#0B1221] hover:bg-slate-800 rounded-lg transition-colors"
              >
                Create Teacher or Student Account
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <footer className="bg-[#0B1221] text-slate-400 border-t border-slate-800 py-10">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm">
          <div className="font-display font-semibold text-white">StudyForge AI</div>
          <div>Multi-Agent Study Material &amp; Quiz Generation Platform</div>
        </div>
      </footer>
    </div>
  );
}
