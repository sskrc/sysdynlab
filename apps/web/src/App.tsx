import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { FullPageSpinner, RequireAuth } from '@/auth/auth';
import { AuthPage } from '@/pages/AuthPage';
import { InvitePage } from '@/pages/InvitePage';
import { ProjectsPage } from '@/pages/ProjectsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { ServerEvents } from '@/lib/serverEvents';

const EditorPage = lazy(() => import('@/editor/EditorPage'));

export function App() {
  return (
    <>
      <ServerEvents />
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route
          path="/"
          element={
            <RequireAuth>
              <ProjectsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/settings"
          element={
            <RequireAuth>
              <SettingsPage />
            </RequireAuth>
          }
        />
        <Route
          path="/invite/:token"
          element={
            <RequireAuth>
              <InvitePage />
            </RequireAuth>
          }
        />
        <Route
          path="/p/:projectId"
          element={
            <RequireAuth>
              <Suspense fallback={<FullPageSpinner />}>
                <EditorPage />
              </Suspense>
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
