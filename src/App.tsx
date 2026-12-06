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

export default function App() {
  // Bearer token held strictly in React state (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [activePage, setActivePage] = useState<PageId>('landing');

  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [packages, setPackages] = useState<StudyPackageSummary[]>([]);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [selectedPackageId, setSelectedPackageId] = useState<string | null>(null);
  const [settingsDocId, setSettingsDocId] = useState<string | null>(null);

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

  useEffect(() => {
    if (token) {
      void loadWorkspaceData(token);
    }
  }, [token, loadWorkspaceData]);

  function handleAuthSuccess(newToken: string, newUser: User) {
    setToken(newToken);
    setUser(newUser);
    setActivePage('dashboard');
  }

  function handleLogout() {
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

  // Enforce student role boundaries in UI navigation (also strictly enforced on server)
  const teacherOnlyPages: PageId[] = ['upload', 'settings', 'monitor', 'accuracy', 'approval'];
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
    </Layout>
  );
}
