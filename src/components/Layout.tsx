import React, { useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  CheckSquare,
  ClipboardCheck,
  FileText,
  FolderUp,
  LayoutDashboard,
  Library,
  LogOut,
  Menu,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { PageId, StudyPackageSummary, User } from '../types';

interface LayoutProps {
  user: User;
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  onLogout: () => void;
  packages: StudyPackageSummary[];
  selectedPackageId: string | null;
  onSelectPackage: (id: string) => void;
  children: React.ReactNode;
}

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: 'Workspace' | 'AI Outputs' | 'Governance';
  teacherOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Workspace' },
  { id: 'upload', label: 'Upload Materials', icon: FolderUp, group: 'Workspace', teacherOnly: true },
  { id: 'settings', label: 'Generation Settings', icon: SlidersHorizontal, group: 'Workspace', teacherOnly: true },
  { id: 'monitor', label: 'AI Generation Monitor', icon: Activity, group: 'Workspace', teacherOnly: true },
  { id: 'notes', label: 'Study Notes', icon: BookOpen, group: 'AI Outputs' },
  { id: 'quiz', label: 'Quiz Preview', icon: ClipboardCheck, group: 'AI Outputs' },
  { id: 'accuracy', label: 'Accuracy Report', icon: ShieldCheck, group: 'AI Outputs', teacherOnly: true },
  { id: 'approval', label: 'Teacher Approval', icon: CheckSquare, group: 'Governance', teacherOnly: true },
  { id: 'library', label: 'My Library', icon: Library, group: 'Governance' },
  { id: 'analytics', label: 'Analytics', icon: BarChart3, group: 'Governance' },
];

const PAGE_TITLES: Record<PageId, string> = {
  landing: 'Overview',
  auth: 'Sign In',
  dashboard: 'Dashboard',
  upload: 'Upload Materials',
  settings: 'Generation Settings',
  monitor: 'AI Generation Monitor',
  notes: 'Study Notes',
  quiz: 'Quiz Preview',
  accuracy: 'Accuracy Report',
  approval: 'Teacher Approval Dashboard',
  library: 'My Library',
  analytics: 'Analytics',
};

export function Layout({
  user,
  activePage,
  onNavigate,
  onLogout,
  packages,
  selectedPackageId,
  onSelectPackage,
  children,
}: LayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const visibleItems = NAV_ITEMS.filter((item) => !item.teacherOnly || user.role === 'teacher');
  const groups: Array<'Workspace' | 'AI Outputs' | 'Governance'> = [
    'Workspace',
    'AI Outputs',
    'Governance',
  ];

  const pendingApprovalCount = packages.filter(
    (p) => p.status === 'Awaiting Teacher Approval'
  ).length;

  const showPackagePicker = ['monitor', 'notes', 'quiz', 'accuracy', 'approval'].includes(
    activePage
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0B1221] text-slate-200 border-r border-slate-800/80">
      <div className="px-6 py-5 border-b border-slate-800/80 flex items-center justify-between">
        <button
          onClick={() => onNavigate('dashboard')}
          className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
        >
          <span className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
            StudyForge AI
          </span>
        </button>
        <button
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 text-slate-400 hover:text-white"
          aria-label="Close navigation"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
        {groups.map((group) => {
          const groupItems = visibleItems.filter((i) => i.group === group);
          if (groupItems.length === 0) return null;
          return (
            <div key={group}>
              <div className="px-3 mb-2 text-xs font-medium text-slate-400 tracking-wide">
                {group}
              </div>
              <div className="space-y-0.5">
                {groupItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activePage === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        onNavigate(item.id);
                        setMobileOpen(false);
                      }}
                      className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.id === 'approval' && pendingApprovalCount > 0 && (
                        <span className="font-mono text-xs tabular-nums text-amber-300 ml-2">
                          {pendingApprovalCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-800/80">
        <div className="px-2 py-1.5 mb-2">
          <div className="text-sm font-medium text-white truncate">{user.fullName}</div>
          <div className="text-xs text-slate-400 truncate mt-0.5">
            {user.role === 'teacher' ? 'Teacher' : 'Student'} · {user.institution}
          </div>
        </div>
        <button
          onClick={onLogout}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800/70 transition-colors"
        >
          <LogOut className="w-4 h-4 text-slate-400" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative w-64 max-w-[82vw] h-full z-10">{sidebarContent}</aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">StudyForge</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-slate-900 truncate">
                {PAGE_TITLES[activePage]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {showPackagePicker && packages.length > 0 && (
              <div className="hidden md:flex items-center gap-2">
                <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                <select
                  value={selectedPackageId || ''}
                  onChange={(e) => onSelectPackage(e.target.value)}
                  aria-label="Select study package"
                  className="max-w-[260px] text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {packages.map((pkg) => (
                    <option key={pkg.id} value={pkg.id}>
                      {pkg.title} ({pkg.status})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {user.role === 'teacher' ? (
              <button
                onClick={() => onNavigate('settings')}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                New Study Package
              </button>
            ) : (
              <button
                onClick={() => onNavigate('library')}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Browse Library
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1360px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
