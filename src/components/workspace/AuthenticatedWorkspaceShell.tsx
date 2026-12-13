import React, { Suspense, lazy, useCallback, useState } from 'react';
import type { ActiveTab } from '../layout/Sidebar';
import { useAppUpdates } from '../../hooks/useAppUpdates';
import { useXOSData } from '../../hooks/useXOSData';

const Header = lazy(() =>
  import('../layout/Header').then(m => ({ default: m.Header }))
);
const Sidebar = lazy(() =>
  import('../layout/Sidebar').then(m => ({ default: m.Sidebar }))
);
const MobileBottomNav = lazy(() =>
  import('../layout/MobileBottomNav').then(m => ({ default: m.MobileBottomNav }))
);
const QuickActionModal = lazy(() =>
  import('../modals/QuickActionModal').then(m => ({ default: m.QuickActionModal }))
);
const AppUpdatesInboxModal = lazy(() =>
  import('../updates/AppUpdatesInboxModal').then(m => ({ default: m.AppUpdatesInboxModal }))
);

interface AuthenticatedWorkspaceShellProps {
  userId?: string;
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  collapsed: boolean;
  setCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  isQuickActionOpen: boolean;
  hasOpenedQuickAction: boolean;
  quickActionDefault: 'expense' | 'income' | 'attendance' | 'goal' | 'savings';
  onCloseQuickAction: () => void;
  children: React.ReactNode;
}

export const AuthenticatedWorkspaceShell: React.FC<AuthenticatedWorkspaceShellProps> = ({
  userId,
  activeTab,
  onSelectTab,
  collapsed,
  setCollapsed,
  isQuickActionOpen,
  hasOpenedQuickAction,
  quickActionDefault,
  onCloseQuickAction,
  children
}) => {
  const data = useXOSData();
  const appUpdates = useAppUpdates(userId);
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

  return (
    <>
      {/* Global Top App Header (Unified across Desktop & Mobile) */}
      <Suspense fallback={<div className="h-[3.75rem] border-b border-black/[0.06] bg-white" />}>
        <Header
          hasUnreadUpdates={appUpdates.hasUnread}
          onOpenInbox={handleOpenInbox}
        />
      </Suspense>

      <div className="flex-1 flex min-w-0">
        {/* Desktop Sidebar */}
        <Suspense fallback={null}>
          <Sidebar
            activeTab={activeTab}
            setActiveTab={onSelectTab}
            collapsed={collapsed}
            setCollapsed={setCollapsed}
            settings={data.settings}
          />
        </Suspense>

        {/* Main Workspace Frame */}
        <div className="flex-1 flex flex-col min-w-0 pb-32 md:pb-8 print:pb-0">
          {children}

          {/* Mobile Navigation Bar */}
          <Suspense fallback={null}>
            <MobileBottomNav
              activeTab={activeTab}
              setActiveTab={onSelectTab}
              settings={data.settings}
            />
          </Suspense>
        </div>
      </div>

      {/* Dashboard Quick Action Modal (Lazy-loaded on first open) */}
      {hasOpenedQuickAction && (
        <Suspense fallback={null}>
          <QuickActionModal
            isOpen={isQuickActionOpen}
            onClose={onCloseQuickAction}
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
            hasUnread={appUpdates.hasUnread}
            isLoading={appUpdates.isLoading}
            error={appUpdates.error}
            onMarkAsRead={appUpdates.markAsRead}
            onMarkAllAsRead={appUpdates.markAllAsRead}
          />
        </Suspense>
      )}
    </>
  );
};
