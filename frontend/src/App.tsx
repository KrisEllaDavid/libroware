import React, { useState, useEffect, useCallback, Suspense, lazy } from "react";
import { Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { useQuery } from "@apollo/client";
import AdminPanel from "./components/AdminPanel";
import LoginPage from "./components/LoginPage";
import UserProfile from "./components/UserProfile";
import Navigation from "./components/Navigation";
import UserActivity from "./components/user/UserActivity";
import UserDashboard from "./components/user/UserDashboard";
import UserBookView from "./components/user/UserBookView";
import { ThemeProvider } from "./context/ThemeContext";
import { AuthProvider, useAuth } from "./context/AuthContext";
import UserSetupForm from "./components/UserSetupForm";
import { ToastProvider } from "./context/ToastContext";
import ToastNotification from "./components/common/ToastNotification";
import SplashScreen from "./components/SplashScreen";
import AboutPage from "./components/AboutPage";
import ElectronSettings from "./components/ElectronSettings";
import OfflineBanner from "./components/common/OfflineBanner";
import { NetworkProvider } from "./context/NetworkContext";
import { InstitutionProvider, useInstitution } from "./context/InstitutionContext";
import SetupWizard from "./components/setup/SetupWizard";
import { GET_SETUP_STATUS } from "./graphql/queries";
import NotificationsPage from "./components/NotificationsPage";
import { Spinner } from "./components/ui";
import { useLiveUpdates } from "./live/liveUpdates";

// pdf.js is most of a megabyte: loaded when someone opens a book, not with the app.
const ReaderPage = lazy(() => import("./components/reader/ReaderPage"));

// Electron: listen for navigate events from main process (e.g. open Settings)
const useElectronNav = () => {
  const navigate = useNavigate();
  useEffect(() => {
    const api = (window as any).electronAPI;
    if (!api?.onNavigate) return;
    const cleanup = api.onNavigate((route: string) => navigate(route));
    return cleanup;
  }, [navigate]);
};

// Tracks whether the splash has already played in this page session.
// Module-level so it survives component remounts without triggering the splash again.
let _splashDone = false;

// Component that conditionally renders based on auth state
const AppContent: React.FC = () => {
  const { isAuthenticated, user, isAdmin, isLibrarian } = useAuth();
  const { institution } = useInstitution();
  const [showSplash, setShowSplash] = useState(!_splashDone);
  useElectronNav();
  // Whatever changes on the server shows on screen within a moment.
  useLiveUpdates(isAuthenticated ? user?.id : null);

  // Until the institution is set up, the wizard replaces the app: for anyone
  // on a fresh install (it asks for the setup code), and for administrators
  // on an install upgraded from a version without it.
  const unconfigured = institution !== null && !institution.configured;
  const { data: setupData } = useQuery<{ setupStatus: { configured: boolean; needsAdmin: boolean } }>(
    GET_SETUP_STATUS,
    { skip: !unconfigured, fetchPolicy: "network-only" }
  );
  const needsAdmin = setupData?.setupStatus.needsAdmin ?? false;
  const showSetup = unconfigured && !!setupData && (needsAdmin || (isAuthenticated && isAdmin()));

  const handleSplashFinish = useCallback(() => {
    _splashDone = true;
    setShowSplash(false);
  }, []);

  if (showSplash) {
    return <SplashScreen onFinish={handleSplashFinish} duration={5000} />;
  }

  if (showSetup) return <SetupWizard needsAdmin={needsAdmin} />;

  const defaultPath = isAdmin()
    ? "/admin?tab=users"
    : isLibrarian()
    ? "/admin"
    : "/dashboard";

  return (
    <>
      <OfflineBanner />
      {!isAuthenticated ? (
        <LoginPage />
      ) : user?.requiresPasswordChange ? (
        <UserSetupForm />
      ) : (
        <>
          <Navigation />
          {/* The nav is fixed at 4rem; `pt-16` is the only place that offset
              lives. Horizontal gutters belong to each page's own `app-shell`
              wrapper — having both this element and the page apply a container
              was what produced the doubled side padding on wide screens. */}
          <main id="main-content" className="pt-16">
            <Routes>
              <Route path="/admin/*" element={<AdminPanel />} />
              <Route path="/profile" element={<UserProfile />} />
              <Route path="/profile/:id" element={<UserProfile />} />
              <Route path="/activity" element={<UserActivity />} />
              <Route
                path="/dashboard"
                element={
                  isAdmin() || isLibrarian() ? (
                    <Navigate to={defaultPath} replace />
                  ) : (
                    <UserDashboard />
                  )
                }
              />
              <Route path="/books" element={<UserBookView />} />
              <Route
                path="/read/:id"
                element={
                  <Suspense
                    fallback={
                      <div className="flex h-[60vh] items-center justify-center">
                        <Spinner size={28} className="text-emerald-600" />
                      </div>
                    }
                  >
                    <ReaderPage />
                  </Suspense>
                }
              />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/electron-settings" element={<ElectronSettings />} />
              <Route path="/" element={<Navigate to={defaultPath} replace />} />
              <Route path="*" element={<Navigate to={defaultPath} replace />} />
            </Routes>
          </main>
          <ToastNotification />
        </>
      )}
    </>
  );
};

const App: React.FC = () => {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <NetworkProvider>
            <InstitutionProvider>
              {/* `min-h-dvh` rather than `min-h-screen`: on mobile Safari the
                  `vh` unit ignores the collapsing address bar, which left a
                  strip of body background below the fold on every page. */}
              <div className="min-h-dvh bg-gray-50 transition-colors duration-200 dark:bg-gray-950">
                <AppContent />
              </div>
            </InstitutionProvider>
          </NetworkProvider>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
};

export default App;
