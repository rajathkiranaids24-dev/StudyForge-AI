import React, { useCallback, useEffect, useState } from 'react';
import { Layout } from './components/Layout';
import { apiFetch } from './lib/api';
import { AccuracyReportPage } from './pages/AccuracyReportPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { GenerationMonitorPage } from './pages/GenerationMonitorPage';
import { GenerationSettingsPage } from './pages/GenerationSettingsPage';
import { LandingPage } from './pages/LandingPage';
import { MyLibraryPage } from './pages/MyLibraryPage';
import { QuizPreviewPage } from './pages/QuizPreviewPage';
import { QuizTakingPage } from './pages/QuizTakingPage';
import { SettingsPage } from './pages/SettingsPage';
import { StudyNotesPage } from './pages/StudyNotesPage';
import { TeacherApprovalPage } from './pages/TeacherApprovalPage';
import { UploadMaterialsPage } from './pages/UploadMaterialsPage';
import type {
  PageId,
  StudyPackageSummary,
  SystemStatus,
  UploadedDocument,
  User,
} from './types';

const STORAGE_TOKEN_KEY = 'studyforge_auth_token';
const STORAGE_PAGE_KEY = 'studyforge_active_page';
const STORAGE_PKG_KEY = 'studyforge_selected_pkg';

export default function App() {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_TOKEN_KEY);
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<User | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem(STORAGE_TOKEN_KEY));
    } catch {
      return false;
    }
  });
  const [activePage, setActivePage] = useState<PageId>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_PAGE_KEY) as PageId | null;
      return saved && saved !== 'landing' && saved !== 'auth' ? saved : 'dashboard';
    } catch {
      return 'landing';
    }
  });

  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [packages, setPackages] = useState<StudyPackageSummary[]>([]);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_PKG_KEY);
    } catch {
      return null;
    }
  });
  const [settingsDocId, setSettingsDocId] = useState<string | null>(null);

  const refreshSystemStatus = useCallback(async () => {
    try {
      const sysRes = await apiFetch<SystemStatus>('/api/system/status');
      setSystemStatus(sysRes);
    } catch {
      // ignore transient errors
    }
  }, []);

  const loadWorkspaceData = useCallback(async (authToken: string) => {
    try {
      const [docsRes, pkgsRes, sysRes] = await Promise.all([
        apiFetch<{ documents: UploadedDocument[] }>('/api/documents', { token: authToken }),
        apiFetch<{ packages: StudyPackageSummary[] }>('/api/packages', { token: authToken }),
        apiFetch<SystemStatus>('/api/system/status'),
      ]);
      setDocuments(docsRes.documents);
      setPackages(pkgsRes.packages);
      setSystemStatus(sysRes);
      setSelectedPackageId((prev) => {
        if (prev && pkgsRes.packages.some((p) => p.id === prev)) return prev;
        return pkgsRes.packages[0]?.id ?? null;
      });
    } catch {
      // Handled per-view if needed
    }
  }, []);

  // Revalidate saved token on page refresh (persists session & workspace across reloads)
  useEffect(() => {
    if (!token) {
      setRestoringSession(false);
      return;
    }
    if (user) {
      void loadWorkspaceData(token);
      setRestoringSession(false);
      return;
    }
    apiFetch<{ user: User }>('/api/auth/me', { token })
      .then((res) => {
        setUser(res.user);
        return loadWorkspaceData(token);
      })
      .catch(() => {
        try {
          localStorage.removeItem(STORAGE_TOKEN_KEY);
        } catch {
          // ignore
        }
        setToken(null);
        setUser(null);
        setActivePage('landing');
      })
      .finally(() => {
        setRestoringSession(false);
      });
  }, [token, user, loadWorkspaceData]);

  useEffect(() => {
    try {
      if (activePage !== 'landing' && activePage !== 'auth') {
        localStorage.setItem(STORAGE_PAGE_KEY, activePage);
      }
    } catch {
      // ignore
    }
  }, [activePage]);

  useEffect(() => {
    try {
      if (selectedPackageId) {
        localStorage.setItem(STORAGE_PKG_KEY, selectedPackageId);
      }
    } catch {
      // ignore
    }
  }, [selectedPackageId]);

  function handleAuthSuccess(newToken: string, newUser: User) {
    try {
      localStorage.setItem(STORAGE_TOKEN_KEY, newToken);
    } catch {
      // ignore
    }
    setToken(newToken);
    setUser(newUser);
    setActivePage('dashboard');
  }

  function handleLogout() {
    try {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
      localStorage.removeItem(STORAGE_PAGE_KEY);
      localStorage.removeItem(STORAGE_PKG_KEY);
    } catch {
      // ignore
    }
    setToken(null);
    setUser(null);
    setDocuments([]);
    setPackages([]);
    setSelectedPackageId(null);
    setActivePage('landing');
  }

  function handleOpenPackage(packageId: string, targetPage: PageId) {
    setSelectedPackageId(packageId);
    setActivePage(targetPage);
  }

  if (restoringSession) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Restoring StudyForge AI workspace...
      </div>
    );
  }

  if (!token || !user) {
    if (activePage === 'auth') {
      return (
        <AuthPage
          onSuccess={handleAuthSuccess}
          onBack={() => setActivePage('landing')}
        />
      );
    }
    return (
      <LandingPage
        onGetStarted={() => setActivePage('auth')}
        onSignIn={() => setActivePage('auth')}
      />
    );
  }

  const teacherOnlyPages: PageId[] = ['quiz', 'accuracy', 'approval'];
  const effectivePage: PageId =
    user.role === 'student' && teacherOnlyPages.includes(activePage) ? 'library' : activePage;

  return (
    <Layout
      user={user}
      activePage={effectivePage}
      onNavigate={setActivePage}
      onLogout={handleLogout}
      packages={packages}
      selectedPackageId={selectedPackageId}
      onSelectPackage={(id) => setSelectedPackageId(id)}
    >
      {effectivePage === 'dashboard' && (
        <DashboardPage
          user={user}
          documents={documents}
          packages={packages}
          systemStatus={systemStatus}
          onNavigate={setActivePage}
          onOpenPackage={handleOpenPackage}
        />
      )}

      {effectivePage === 'upload' && (
        <UploadMaterialsPage
          token={token}
          documents={documents}
          onDocumentsChanged={() => loadWorkspaceData(token)}
          onStartGenerationForDoc={(docId) => {
            setSettingsDocId(docId);
            setActivePage('settings');
          }}
        />
      )}

      {effectivePage === 'settings' && (
        <GenerationSettingsPage
          token={token}
          documents={documents}
          initialDocumentId={settingsDocId}
          onGoToUpload={() => setActivePage('upload')}
          onWorkflowStarted={(pkgId) => {
            setSelectedPackageId(pkgId);
            void loadWorkspaceData(token);
            setActivePage('monitor');
          }}
        />
      )}

      {effectivePage === 'monitor' && (
        <GenerationMonitorPage
          token={token}
          packageId={selectedPackageId}
          onNavigate={setActivePage}
          onPackagesRefresh={() => loadWorkspaceData(token)}
        />
      )}

      {effectivePage === 'notes' && (
        <StudyNotesPage
          token={token}
          packageId={selectedPackageId}
          onNavigate={setActivePage}
        />
      )}

      {effectivePage === 'take-quiz' && (
        <QuizTakingPage
          token={token}
          packageId={selectedPackageId}
          onNavigate={setActivePage}
        />
      )}

      {effectivePage === 'quiz' && (
        <QuizPreviewPage
          token={token}
          packageId={selectedPackageId}
          onNavigate={setActivePage}
        />
      )}

      {effectivePage === 'accuracy' && (
        <AccuracyReportPage
          token={token}
          packageId={selectedPackageId}
          systemStatus={systemStatus}
          onNavigate={setActivePage}
        />
      )}

      {effectivePage === 'approval' && (
        <TeacherApprovalPage
          token={token}
          packageId={selectedPackageId}
          onPackagesRefresh={() => loadWorkspaceData(token)}
          onNavigate={setActivePage}
        />
      )}

      {effectivePage === 'library' && (
        <MyLibraryPage token={token} onOpenPackage={handleOpenPackage} />
      )}

      {effectivePage === 'analytics' && <AnalyticsPage token={token} />}

      {effectivePage === 'config' && (
        <SettingsPage
          user={user}
          systemStatus={systemStatus}
          onRefreshStatus={refreshSystemStatus}
        />
      )}
    </Layout>
  );
}
