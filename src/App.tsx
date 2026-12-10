import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ActiveTab, NAV_ITEMS, Sidebar } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { WelcomeView } from './components/welcome/WelcomeView';
import { SplashScreen } from './components/common/SplashScreen';
import { OfflineIndicator } from './components/common/OfflineIndicator';

import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { useAppUpdates } from './hooks/useAppUpdates';
import { useXOSData } from './hooks/useXOSData';
import { DateRangeFilter } from './types';
import { clearAuthUrlParams } from './utils/authValidation';
import {
  applySeoConfig,
  getPathForAuthRoute,
  getPublicOrAuthSeoConfig,
  getWorkspaceSeoConfig,
  normalizePathname,
  PublicOrAuthRoute,
  resolveAuthRouteFromLocation
} from './utils/seo';

// Lazy-loaded Workspace Views
const DashboardView = lazy(() =>
  import('./components/dashboard/DashboardView').then(m => ({ default: m.DashboardView }))
);
const GoalsAndSavingsView = lazy(() =>
  import('./components/goals/GoalsAndSavingsView').then(m => ({ default: m.GoalsAndSavingsView }))
);
const ExpensesView = lazy(() =>
  import('./components/expenses/ExpensesView').then(m => ({ default: m.ExpensesView }))
);
const IncomeView = lazy(() =>
  import('./components/income/IncomeView').then(m => ({ default: m.IncomeView }))
);
const DebtView = lazy(() =>
  import('./components/debt/DebtView').then(m => ({ default: m.DebtView }))
);
const WorkView = lazy(() =>
  import('./components/work/WorkView').then(m => ({ default: m.WorkView }))
);
const SalaryView = lazy(() =>
  import('./components/salary/SalaryView').then(m => ({ default: m.SalaryView }))
);
const ReportsView = lazy(() =>
  import('./components/reports/ReportsView').then(m => ({ default: m.ReportsView }))
);
const NotesView = lazy(() =>
  import('./components/notes/NotesView').then(m => ({ default: m.NotesView }))
);
const CalculatorView = lazy(() =>
  import('./components/calculator/CalculatorView').then(m => ({ default: m.CalculatorView }))
);
const AiAgentView = lazy(() =>
  import('./components/ai/AiAgentView').then(m => ({ default: m.AiAgentView }))
);
const SettingsView = lazy(() =>
  import('./components/settings/SettingsView').then(m => ({ default: m.SettingsView }))
);

// Lazy-loaded Auth Views (WelcomeView remains eager for immediate LCP)
const LoginView = lazy(() =>
  import('./components/auth/LoginView').then(m => ({ default: m.LoginView }))
);
const SignUpView = lazy(() =>
  import('./components/auth/SignUpView').then(m => ({ default: m.SignUpView }))
);
const MagicLinkView = lazy(() =>
  import('./components/auth/MagicLinkView').then(m => ({ default: m.MagicLinkView }))
);
const ForgotPasswordView = lazy(() =>
  import('./components/auth/ForgotPasswordView').then(m => ({ default: m.ForgotPasswordView }))
);
const ResetPasswordView = lazy(() =>
  import('./components/auth/ResetPasswordView').then(m => ({ default: m.ResetPasswordView }))
);
const VerifyEmailView = lazy(() =>
  import('./components/auth/VerifyEmailView').then(m => ({ default: m.VerifyEmailView }))
);
const AuthCallbackView = lazy(() =>
  import('./components/auth/AuthCallbackView').then(m => ({ default: m.AuthCallbackView }))
);

const QuickActionModal = lazy(() =>
  import('./components/modals/QuickActionModal').then(m => ({ default: m.QuickActionModal }))
);
const AppUpdatesInboxModal = lazy(() =>
  import('./components/updates/AppUpdatesInboxModal').then(m => ({ default: m.AppUpdatesInboxModal }))
);
const NotFoundView = lazy(() =>
  import('./components/common/NotFoundView').then(m => ({ default: m.NotFoundView }))
);

export type AuthRoute = PublicOrAuthRoute;

const AuthRouteFallback: React.FC = () => (
  <div className="min-h-screen min-h-[100dvh] bg-[#f5f5f7] flex items-center justify-center p-4" aria-busy="true">
    <div className="w-8 h-8 rounded-full border-2 border-black/[0.08] border-t-[#0071e3] animate-spin" />
  </div>
);

const WorkspaceViewFallback: React.FC = () => (
  <div className="min-h-[60vh] space-y-6 animate-pulse" aria-busy="true">
    <div className="pb-3 border-b border-black/[0.06] space-y-2">
      <div className="h-7 w-48 bg-[#f5f5f7] rounded-xl" />
      <div className="h-4 w-72 bg-[#f5f5f7] rounded-lg" />
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
      <div className="h-36 bg-[#f5f5f7] rounded-2xl" />
      <div className="lg:col-span-3 h-36 bg-[#f5f5f7] rounded-2xl" />
    </div>
    <div className="h-64 bg-[#f5f5f7] rounded-2xl" />
  </div>
);

const TAB_TRANSITION = { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const };

function XOSApplication() {
  const data = useXOSData();
  const { user, loading, initError, retryInitialization, dismissInitError, isPasswordRecovery, markPasswordRecovery } = useAuth();

  // Authentication & Public Navigation State
  const [authRoute, setAuthRoute] = useState<AuthRoute>(() => {
    if (typeof window === 'undefined') return 'welcome';
    return resolveAuthRouteFromLocation(window.location);
  });

  // Normalize /index.html or trailing slash duplicate URLs and sync browser Back/Forward
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const rawPath = window.location.pathname || '/';
    const normalized = normalizePathname(rawPath);
    if (rawPath === '/index.html' || (rawPath.length > 1 && rawPath.endsWith('/'))) {
      const targetUrl = `${normalized}${window.location.search}${window.location.hash}` || '/';
      window.history.replaceState(null, '', targetUrl);
    }

    const handlePopState = () => {
      setAuthRoute(resolveAuthRouteFromLocation(window.location));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const [registeredEmail, setRegisteredEmail] = useState<string>('');

  // Handle verified password recovery flag from AuthContext
  useEffect(() => {
    if (isPasswordRecovery && user) {
      setAuthRoute('reset-password');
    }
  }, [isPasswordRecovery, user]);

  // Workspace Navigation State
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [collapsed, setCollapsed] = useState(false);
  const [dateFilter, setDateFilter] = useState<DateRangeFilter>({ preset: 'this_month' });
  const [isDateCustomizeOpen, setIsDateCustomizeOpen] = useState(false);
  const [isAiActive, setIsAiActive] = useState(false);

  useEffect(() => {
    if (activeTab !== 'dashboard' && isDateCustomizeOpen) {
      setIsDateCustomizeOpen(false);
    }
    if (activeTab !== 'ai-agent' && isAiActive) {
      setIsAiActive(false);
    }
  }, [activeTab, isDateCustomizeOpen, isAiActive]);

  // Quick Action Modal State (lazy-mounted on first open)
  const [isQuickActionOpen, setIsQuickActionOpen] = useState(false);
  const [hasOpenedQuickAction, setHasOpenedQuickAction] = useState(false);
  const [quickActionDefault, setQuickActionDefault] = useState<'expense' | 'income' | 'attendance' | 'goal' | 'savings'>('expense');

  // Centralized App Updates Inbox State
  const appUpdates = useAppUpdates(user?.id);
  const [isInboxOpen, setIsInboxOpen] = useState(false);
  const [hasOpenedInbox, setHasOpenedInbox] = useState(false);

  const handleOpenInbox = useCallback(() => {
    setHasOpenedInbox(true);
    setIsInboxOpen(true);
    void appUpdates.refresh();
  }, [appUpdates]);

  const handleCloseInbox = useCallback(() => {
    setIsInboxOpen(false);
  }, []);

  const handleOpenQuickAction = useCallback((action: 'expense' | 'income' | 'attendance' | 'goal' | 'savings' = 'expense') => {
    setQuickActionDefault(action);
    setHasOpenedQuickAction(true);
    setIsQuickActionOpen(true);
  }, []);

  const handleCloseQuickAction = useCallback(() => {
    setIsQuickActionOpen(false);
  }, []);

  const isAuthenticated = Boolean(user);
  const showingAuthScreen = !isAuthenticated || authRoute === 'callback' || authRoute === 'reset-password';

  const navigateAuthRoute = useCallback((nextRoute: Exclude<AuthRoute, 'not-found'>) => {
    setAuthRoute(nextRoute);
    if (typeof window !== 'undefined' && typeof window.history?.pushState === 'function') {
      const targetPath = getPathForAuthRoute(nextRoute);
      const currentNormalized = normalizePathname(window.location.pathname);
      if (currentNormalized !== targetPath || window.location.hash) {
        try {
          window.history.pushState(null, '', targetPath);
        } catch {
          // Ignore history API restrictions in embedded contexts
        }
      }
    }
  }, []);

  // Clean auth URL parameters/hashes once authenticated in workspace,
  // and ensure signing out resets stale callback/verify routes back to welcome.
  useEffect(() => {
    if (isAuthenticated && !showingAuthScreen) {
      clearAuthUrlParams();
      if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
        const currentPath = normalizePathname(window.location.pathname);
        if (currentPath !== '/') {
          try {
            window.history.replaceState(null, '', `/${window.location.search}${window.location.hash}`);
          } catch {
            // Ignore history restrictions
          }
        }
      }
      if (authRoute !== 'welcome') {
        setAuthRoute('welcome');
      }
    }
  }, [isAuthenticated, showingAuthScreen, authRoute]);

  const navigateWelcome = useCallback(() => {
    clearAuthUrlParams();
    navigateAuthRoute('welcome');
  }, [navigateAuthRoute]);

  const handleAuthCallbackSuccess = useCallback(() => {
    clearAuthUrlParams();
    navigateAuthRoute('welcome');
  }, [navigateAuthRoute]);

  const navigateLogin = useCallback(() => {
    navigateAuthRoute('login');
  }, [navigateAuthRoute]);

  const navigateResetPassword = useCallback(() => {
    markPasswordRecovery();
    navigateAuthRoute('reset-password');
  }, [markPasswordRecovery, navigateAuthRoute]);

  // Route-accurate SEO title, description, canonical & robots indexability (never expose private user info)
  useEffect(() => {
    if (loading) {
      applySeoConfig(getPublicOrAuthSeoConfig(authRoute));
      return;
    }
    if (showingAuthScreen) {
      applySeoConfig(getPublicOrAuthSeoConfig(authRoute));
      return;
    }
    const navLabel =
      activeTab === 'ai-agent'
        ? 'OVELIS AI'
        : activeTab === 'savings'
          ? 'Goals & Savings'
          : NAV_ITEMS.find(item => item.id === activeTab)?.label || 'Dashboard';
    applySeoConfig(getWorkspaceSeoConfig(navLabel));
  }, [loading, showingAuthScreen, authRoute, activeTab]);

  // 1. Initial Session Loading & Error Recovery Splash Screen
  if (loading || initError) {
    return (
      <>
        <OfflineIndicator />
        <SplashScreen
          error={initError}
          onRetry={retryInitialization}
          onContinue={dismissInitError}
        />
      </>
    );
  }

  // 2. Unauthenticated Routes (Unless exploring as Demo Guest)
  if (showingAuthScreen) {
    return (
      <>
        <OfflineIndicator />
        <Suspense fallback={<AuthRouteFallback />}>
        <AnimatePresence mode="wait">
          {authRoute === 'welcome' && (
            <WelcomeView 
              key="welcome" 
              onNavigate={(route) => navigateAuthRoute(route)} 
            />
          )}

          {authRoute === 'login' && (
            <LoginView
              key="login"
              onNavigate={navigateAuthRoute}
              onSuccess={handleAuthCallbackSuccess}
            />
          )}

          {authRoute === 'signup' && (
            <SignUpView
              key="signup"
              onNavigate={navigateAuthRoute}
              onSuccess={navigateWelcome}
              onSetRegisteredEmail={setRegisteredEmail}
            />
          )}

          {authRoute === 'magic-link' && (
            <MagicLinkView
              key="magic-link"
              onNavigate={navigateAuthRoute}
            />
          )}

          {authRoute === 'forgot-password' && (
            <ForgotPasswordView
              key="forgot-password"
              onNavigate={navigateAuthRoute}
            />
          )}

          {authRoute === 'reset-password' && (
            <ResetPasswordView
              key="reset-password"
              onSuccess={navigateWelcome}
              onNavigateLogin={navigateLogin}
              onNavigateForgotPassword={() => navigateAuthRoute('forgot-password')}
            />
          )}

          {authRoute === 'verify-email' && (
            <VerifyEmailView
              key="verify-email"
              email={registeredEmail}
              onNavigateLogin={navigateLogin}
            />
          )}

          {authRoute === 'callback' && (
            <AuthCallbackView
              key="callback"
              onSuccess={handleAuthCallbackSuccess}
              onPasswordRecovery={navigateResetPassword}
              onNavigateLogin={navigateLogin}
            />
          )}

          {authRoute === 'not-found' && (
            <NotFoundView
              key="not-found"
              onNavigateHome={navigateWelcome}
              onNavigateLogin={navigateLogin}
            />
          )}
        </AnimatePresence>
      </Suspense>
      </>
    );
  }

  // 3. Authenticated Workspace
  return (
    <div className="min-h-screen min-h-[100dvh] flex flex-col bg-white text-[#1d1d1f] antialiased">
      <OfflineIndicator />

      {/* Global Top App Header (Unified across Desktop & Mobile) */}
      <Header
        activeTab={activeTab}
        dateFilter={dateFilter}
        setDateFilter={setDateFilter}
        isDateCustomizeOpen={isDateCustomizeOpen}
        setIsDateCustomizeOpen={setIsDateCustomizeOpen}
        unreadUpdatesCount={appUpdates.unreadCount}
        onOpenInbox={handleOpenInbox}
        settings={data.settings}
        isAiActive={isAiActive}
      />

      <div className="flex-1 flex min-w-0">
        {/* Desktop Sidebar */}
        <Sidebar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          collapsed={collapsed}
          setCollapsed={setCollapsed}
          settings={data.settings}
        />

        {/* Main Workspace Frame */}
        <div className="flex-1 flex flex-col min-w-0 pb-32 md:pb-8 print:pb-0">
          {/* Workspace Body Content with Instant-Mount GPU-Composited Transitions */}
          <main className="flex-1 p-3.5 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto relative overflow-x-clip print:p-0 print:max-w-none print:overflow-visible">
            <Suspense fallback={<WorkspaceViewFallback />}>
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={TAB_TRANSITION}
                className="w-full"
              >
                {activeTab === 'dashboard' && (
                  <DashboardView
                    dateFilter={dateFilter}
                    onOpenQuickAction={handleOpenQuickAction}
                    onNavigateTab={setActiveTab}
                    onEditCustomDateRange={() => setIsDateCustomizeOpen(true)}
                  />
                )}

                {(activeTab === 'goals' || activeTab === 'savings') && <GoalsAndSavingsView />}
                {activeTab === 'expenses' && <ExpensesView />}
                {activeTab === 'income' && <IncomeView />}
                {activeTab === 'debt' && <DebtView />}
                {activeTab === 'attendance' && <WorkView />}
                {activeTab === 'salary' && <SalaryView />}
                {activeTab === 'reports' && <ReportsView />}
                {activeTab === 'notes' && <NotesView />}
                {activeTab === 'calculator' && <CalculatorView />}
                {activeTab === 'ai-agent' && <AiAgentView onActivityChange={setIsAiActive} />}
                {activeTab === 'settings' && <SettingsView />}
              </motion.div>
            </Suspense>
          </main>

          {/* Mobile Navigation Bar */}
          <MobileBottomNav
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            settings={data.settings}
          />
        </div>
      </div>

      {/* Dashboard Quick Action Modal (Lazy-loaded on first open) */}
      {hasOpenedQuickAction && (
        <Suspense fallback={null}>
          <QuickActionModal
            isOpen={isQuickActionOpen}
            onClose={handleCloseQuickAction}
            defaultAction={quickActionDefault}
          />
        </Suspense>
      )}

      {/* Centralized App Updates Inbox Modal (Lazy-loaded on first open) */}
      {hasOpenedInbox && (
        <Suspense fallback={null}>
          <AppUpdatesInboxModal
            isOpen={isInboxOpen}
            onClose={handleCloseInbox}
            updates={appUpdates.updates}
            unreadCount={appUpdates.unreadCount}
            isPublisher={appUpdates.isPublisher}
            isLoading={appUpdates.isLoading}
            error={appUpdates.error}
            onRefresh={appUpdates.refresh}
            onMarkAsRead={appUpdates.markAsRead}
            onMarkAllAsRead={appUpdates.markAllAsRead}
            onSaveUpdate={appUpdates.saveUpdate}
            onSetStatus={appUpdates.setUpdateStatus}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <XOSApplication />
      </AuthProvider>
    </ThemeProvider>
  );
}
