import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Cpu,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Megaphone,
  Menu,
  RefreshCw,
  Settings,
  ShieldCheck,
  User,
  Users,
  X
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { MOTION_EASINGS, MOTION_SPRINGS, dropdownVariants } from '../../utils/motion';
import { useAuth } from '../../context/AuthContext';
import { XOSLogo } from '../common/XOSLogo';
import {
  ADMIN_NAV_ITEMS,
  AdminDashboardPayload,
  AdminSectionId,
  LiveAdminAuditLog,
  VerifiedAdminSession
} from './adminTypes';
import { OverviewScreen } from './screens/OverviewScreen';
import { UsersScreen } from './screens/UsersScreen';
import { AnalyticsScreen } from './screens/AnalyticsScreen';
import { AiManagementScreen } from './screens/AiManagementScreen';
import { PlansScreen } from './screens/PlansScreen';
import { AnnouncementsScreen } from './screens/AnnouncementsScreen';
import { SupportScreen } from './screens/SupportScreen';
import { SecurityAuditScreen } from './screens/SecurityAuditScreen';
import { AdminSettingsScreen } from './screens/AdminSettingsScreen';

interface AdminConsoleProps {
  verifiedAdmin: VerifiedAdminSession;
  onExitToApp: () => void;
  onSignedOut: () => void;
}

const ADMIN_GROUPS: Array<{
  title: string;
  items: typeof ADMIN_NAV_ITEMS;
}> = [
  {
    title: 'Core',
    items: ADMIN_NAV_ITEMS.filter((i) => i.category === 'core')
  },
  {
    title: 'Platform',
    items: ADMIN_NAV_ITEMS.filter((i) => i.category === 'platform')
  },
  {
    title: 'Governance',
    items: ADMIN_NAV_ITEMS.filter((i) => i.category === 'governance')
  }
];

function renderAdminNavIcon(id: AdminSectionId, className = 'w-[18px] h-[18px] shrink-0') {
  switch (id) {
    case 'overview':
      return <LayoutDashboard className={className} aria-hidden="true" />;
    case 'users':
      return <Users className={className} aria-hidden="true" />;
    case 'analytics':
      return <BarChart3 className={className} aria-hidden="true" />;
    case 'ai':
      return <Cpu className={className} aria-hidden="true" />;
    case 'plans':
      return <CreditCard className={className} aria-hidden="true" />;
    case 'announcements':
      return <Megaphone className={className} aria-hidden="true" />;
    case 'support':
      return <LifeBuoy className={className} aria-hidden="true" />;
    case 'security':
      return <ShieldCheck className={className} aria-hidden="true" />;
    case 'settings':
      return <Settings className={className} aria-hidden="true" />;
  }
}

export const AdminConsole: React.FC<AdminConsoleProps> = ({
  verifiedAdmin,
  onExitToApp,
  onSignedOut
}) => {
  const prefersReducedMotion = useReducedMotion();
  const { session, signOut } = useAuth();

  const [activeSection, setActiveSection] = useState<AdminSectionId>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const [windowDays, setWindowDays] = useState<7 | 30 | 90>(30);
  const [dashboardData, setDashboardData] = useState<AdminDashboardPayload | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  const [liveAuditLogs, setLiveAuditLogs] = useState<LiveAdminAuditLog[]>([]);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);

  const profileRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  const activeNavMeta =
    ADMIN_NAV_ITEMS.find((item) => item.id === activeSection) || ADMIN_NAV_ITEMS[0];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadDashboard = useCallback(
    async (daysToFetch: 7 | 30 | 90) => {
      const token = session?.access_token;
      if (!token) return;

      setDashboardLoading(true);
      setDashboardError(null);

      try {
        const res = await fetch(`/api/admin/dashboard?days=${daysToFetch}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
          }
        });

        const payload = (await res.json().catch(() => ({}))) as Partial<AdminDashboardPayload> & {
          error?: string;
        };

        if (!mountedRef.current) return;

        if (!res.ok) {
          setDashboardError(
            payload.error || 'Unable to load live metrics from Supabase.'
          );
          return;
        }

        setDashboardData(payload as AdminDashboardPayload);
      } catch {
        if (mountedRef.current) {
          setDashboardError('Network error while connecting to admin metrics API.');
        }
      } finally {
        if (mountedRef.current) {
          setDashboardLoading(false);
        }
      }
    },
    [session?.access_token]
  );

  const loadAuditLogs = useCallback(async () => {
    const token = session?.access_token;
    if (!token) return;

    setAuditLoading(true);
    setAuditError(null);

    try {
      const res = await fetch('/api/admin/audit', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json'
        }
      });

      const payload = (await res.json().catch(() => ({}))) as {
        logs?: LiveAdminAuditLog[];
        schemaReady?: boolean;
        error?: string;
      };

      if (!mountedRef.current) return;

      if (!res.ok) {
        setAuditError(payload.error || 'Unable to load audit logs.');
        return;
      }

      setLiveAuditLogs(Array.isArray(payload.logs) ? payload.logs : []);
      if (payload.schemaReady === false) {
        setAuditError(
          'Admin audit table is not ready yet. Apply migration 20261201_admin_role_rbac.sql.'
        );
      }
    } catch {
      if (mountedRef.current) {
        setAuditError('Network error while loading admin audit logs.');
      }
    } finally {
      if (mountedRef.current) {
        setAuditLoading(false);
      }
    }
  }, [session?.access_token]);

  const recordAuditEvent = useCallback(
    async (action: string, targetType = '', targetId = '', metadata: Record<string, unknown> = {}) => {
      const token = session?.access_token;
      if (!token) return;
      try {
        await fetch('/api/admin/audit', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action, targetType, targetId, metadata })
        });
        void loadAuditLogs();
      } catch {
        // Non-blocking audit record
      }
    },
    [loadAuditLogs, session?.access_token]
  );

  useEffect(() => {
    void loadDashboard(windowDays);
  }, [loadDashboard, windowDays]);

  useEffect(() => {
    void loadAuditLogs();
  }, [loadAuditLogs]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileDrawerOpen(false);
        setIsProfileOpen(false);
      }
    };
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (profileRef.current && !profileRef.current.contains(target)) {
        setIsProfileOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mobileDrawerOpen]);

  const handleSelectSection = (next: AdminSectionId) => {
    setActiveSection(next);
    setMobileDrawerOpen(false);
    setIsProfileOpen(false);
  };

  const handleExitClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onExitToApp();
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setIsProfileOpen(false);
    try {
      await recordAuditEvent('admin_signed_out', 'session', verifiedAdmin.userId);
      await signOut();
      onSignedOut();
    } finally {
      if (mountedRef.current) {
        setSigningOut(false);
      }
    }
  };

  const handleRefreshAll = () => {
    void loadDashboard(windowDays);
    void loadAuditLogs();
  };

  const renderSection = () => {
    switch (activeSection) {
      case 'overview':
        return (
          <OverviewScreen
            data={dashboardData}
            loading={dashboardLoading}
            error={dashboardError}
            windowDays={windowDays}
            onChangeWindowDays={setWindowDays}
            onRetry={() => void loadDashboard(windowDays)}
            onNavigateSection={handleSelectSection}
          />
        );
      case 'users':
        return (
          <UsersScreen
            accessToken={session?.access_token || ''}
            onAuditEvent={(action, targetType, targetId, metadata) =>
              void recordAuditEvent(action, targetType, targetId, metadata)
            }
          />
        );
      case 'analytics':
        return (
          <AnalyticsScreen
            data={dashboardData}
            loading={dashboardLoading}
            error={dashboardError}
            windowDays={windowDays}
            onChangeWindowDays={setWindowDays}
            onRetry={() => void loadDashboard(windowDays)}
            onAuditExport={(format) =>
              void recordAuditEvent('admin_analytics_exported', 'report', format, {
                window_days: windowDays
              })
            }
          />
        );
      case 'ai':
        return (
          <AiManagementScreen
            data={dashboardData}
            loading={dashboardLoading}
            error={dashboardError}
            onRetry={() => void loadDashboard(windowDays)}
          />
        );
      case 'plans':
        return (
          <PlansScreen
            accessToken={session?.access_token || ''}
            onDataChanged={() => {
              void loadDashboard(windowDays);
              void loadAuditLogs();
            }}
          />
        );
      case 'announcements':
        return (
          <AnnouncementsScreen
            accessToken={session?.access_token || ''}
            onDataChanged={() => {
              void loadDashboard(windowDays);
              void loadAuditLogs();
            }}
          />
        );
      case 'support':
        return (
          <SupportScreen
            accessToken={session?.access_token || ''}
            onDataChanged={() => {
              void loadDashboard(windowDays);
              void loadAuditLogs();
            }}
          />
        );
      case 'security':
        return (
          <SecurityAuditScreen
            accessToken={session?.access_token || ''}
            liveAuditLogs={liveAuditLogs}
            loading={auditLoading}
            error={auditError}
            onRefresh={() => void loadAuditLogs()}
            verifiedAdmin={verifiedAdmin}
          />
        );
      case 'settings':
        return (
          <AdminSettingsScreen
            accessToken={session?.access_token || ''}
            verifiedAdmin={verifiedAdmin}
            data={dashboardData}
            onSettingsSaved={() => void loadAuditLogs()}
            onSignOut={() => void handleSignOut()}
          />
        );
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] flex bg-white text-[#1d1d1f] antialiased">
      {/* Desktop & Tablet Collapsible Sidebar */}
      <aside
        aria-label="Admin Navigation"
        className={`hidden md:flex flex-col bg-[#fbfbfd] border-r border-black/[0.06] transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] shrink-0 sticky top-0 h-screen z-30 ${
          sidebarCollapsed ? 'w-[76px]' : 'w-[252px]'
        }`}
      >
        <div className="h-16 flex items-center justify-between px-4 border-b border-black/[0.06]">
          <div className="flex items-center gap-2.5 overflow-hidden">
            <XOSLogo size="md" alt="OVELIS logo" />
            {!sidebarCollapsed && (
              <div className="flex flex-col min-w-0">
                <span className="font-semibold text-[15px] text-[#1d1d1f] tracking-[-0.02em] leading-none truncate">
                  OVELIS
                </span>
                <span className="text-[11px] text-[#0071e3] font-medium mt-1 truncate">
                  Admin Console
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expand admin sidebar' : 'Collapse admin sidebar'}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-xl text-[#86868b] hover:text-[#1d1d1f] hover:bg-black/[0.04] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]"
          >
            {sidebarCollapsed ? (
              <ChevronRight className="w-4 h-4" />
            ) : (
              <ChevronLeft className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 py-4 px-2.5 space-y-5 overflow-y-auto">
          {ADMIN_GROUPS.map((group) => (
            <div key={group.title} className="space-y-1">
              {!sidebarCollapsed ? (
                <div className="px-3 pb-1 text-[11px] font-medium text-[#86868b]">
                  {group.title}
                </div>
              ) : (
                <div className="h-px bg-black/[0.06] mx-2 my-2" aria-hidden="true" />
              )}

              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const isActive = activeSection === item.id;
                  return (
                    <div key={item.id} className="relative group">
                      <button
                        type="button"
                        onClick={() => handleSelectSection(item.id)}
                        aria-current={isActive ? 'page' : undefined}
                        className={`relative w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13px] cursor-pointer text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] ${
                          isActive
                            ? 'text-[#1d1d1f] font-semibold'
                            : 'text-[#6e6e73] font-medium hover:text-[#1d1d1f] hover:bg-black/[0.03]'
                        } ${sidebarCollapsed ? 'justify-center px-0 min-h-[42px]' : 'min-h-[38px]'}`}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="ovelis-admin-nav-bg"
                            transition={
                              prefersReducedMotion ? { duration: 0 } : MOTION_SPRINGS.navIndicator
                            }
                            className="absolute inset-0 rounded-xl bg-white shadow-2xs ring-1 ring-black/[0.06]"
                            aria-hidden="true"
                          />
                        )}
                        {isActive && !sidebarCollapsed && (
                          <motion.span
                            layoutId="ovelis-admin-nav-accent"
                            transition={
                              prefersReducedMotion ? { duration: 0 } : MOTION_SPRINGS.navIndicator
                            }
                            className="absolute left-1 top-2 bottom-2 w-[2.5px] rounded-full bg-[#0071e3] z-10"
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={`relative z-10 flex items-center justify-center transition-colors ${
                            isActive
                              ? 'text-[#0071e3]'
                              : 'text-[#86868b] group-hover:text-[#1d1d1f]'
                          }`}
                        >
                          {renderAdminNavIcon(item.id)}
                        </span>
                        {!sidebarCollapsed && (
                          <span className="relative z-10 truncate flex-1 whitespace-nowrap">
                            {item.label}
                          </span>
                        )}
                      </button>

                      {sidebarCollapsed && (
                        <div
                          role="tooltip"
                          className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2.5 z-50 px-2.5 py-1 rounded-lg bg-[#1d1d1f] text-white text-[11px] font-medium whitespace-nowrap shadow-lg opacity-0 group-hover:opacity-100 transition-opacity duration-150"
                        >
                          {item.label}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-2.5 border-t border-black/[0.06] space-y-1">
          <a
            href="/"
            onClick={handleExitClick}
            title="Return to OVELIS Workspace"
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.04] transition-colors ${
              sidebarCollapsed ? 'justify-center px-0' : ''
            }`}
          >
            {!sidebarCollapsed && <span className="truncate">Return to OVELIS</span>}
            <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden="true" />
          </a>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            title="Sign Out"
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium text-[#c92a2a] hover:bg-[#fef2f2] transition-colors cursor-pointer disabled:opacity-50 ${
              sidebarCollapsed ? 'justify-center px-0' : ''
            }`}
          >
            {!sidebarCollapsed && <span className="truncate">Sign Out</span>}
            <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      <AnimatePresence>
        {mobileDrawerOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.2 }}
            onClick={() => setMobileDrawerOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Mobile Admin Navigation"
            className="fixed inset-0 z-50 md:hidden bg-black/35 backdrop-blur-xs flex"
          >
            <motion.aside
              initial={prefersReducedMotion ? false : { x: '-100%' }}
              animate={{ x: 0 }}
              exit={prefersReducedMotion ? undefined : { x: '-100%' }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.24, ease: MOTION_EASINGS.fluid }}
              onClick={(e) => e.stopPropagation()}
              className="w-[280px] max-w-[84vw] h-full bg-white border-r border-black/[0.08] flex flex-col shadow-2xl"
            >
              <div className="h-16 px-4 border-b border-black/[0.06] flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <XOSLogo size="sm" alt="OVELIS logo" />
                  <div>
                    <span className="block text-sm font-semibold text-[#1d1d1f] leading-none">
                      OVELIS
                    </span>
                    <span className="block text-[11px] font-medium text-[#0071e3] mt-1">
                      Admin Console
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileDrawerOpen(false)}
                  aria-label="Close admin menu"
                  className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-[#86868b] hover:text-[#1d1d1f] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="flex-1 overflow-y-auto p-3 space-y-5">
                {ADMIN_GROUPS.map((group) => (
                  <div key={group.title} className="space-y-1">
                    <div className="px-3 pb-1 text-[11px] font-medium text-[#86868b]">
                      {group.title}
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map((item) => {
                        const isActive = activeSection === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleSelectSection(item.id)}
                            className={`w-full min-h-[44px] px-3 rounded-xl flex items-center gap-3 text-[14px] text-left transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-[#e8f2ff] text-[#0071e3] font-semibold'
                                : 'text-[#1d1d1f] font-medium hover:bg-[#f5f5f7]'
                            }`}
                          >
                            {renderAdminNavIcon(item.id)}
                            <span className="truncate">{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </nav>

              <div className="p-3 border-t border-black/[0.06] space-y-2">
                <a
                  href="/"
                  onClick={handleExitClick}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#f5f5f7] text-[13px] font-medium text-[#1d1d1f] flex items-center justify-between"
                >
                  <span>Return to OVELIS</span>
                  <ArrowUpRight className="w-4 h-4 text-[#6e6e73]" />
                </a>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={signingOut}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#fef2f2] text-[13px] font-medium text-[#c92a2a] flex items-center justify-between cursor-pointer"
                >
                  <span>Sign Out</span>
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="pt-[env(safe-area-inset-top,0px)] min-h-[calc(4rem+env(safe-area-inset-top,0px))] border-b border-black/[0.06] liquid-glass px-4 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open admin navigation"
              className="md:hidden min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl text-[#1d1d1f] hover:bg-black/[0.04] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-[17px] sm:text-lg font-semibold text-[#1d1d1f] tracking-[-0.015em] truncate leading-none">
                  {activeNavMeta.label}
                </h1>
                <span className="hidden lg:inline-block text-xs text-[#86868b] font-normal pl-2.5 border-l border-black/[0.08] whitespace-nowrap">
                  OVELIS Admin · Live Supabase
                </span>
              </div>
              <p className="hidden sm:block text-xs text-[#6e6e73] truncate mt-0.5">
                {activeNavMeta.description}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={dashboardLoading}
              aria-label="Refresh live dashboard data"
              title="Refresh live data"
              className="min-h-[42px] min-w-[42px] sm:min-h-[38px] sm:min-w-[38px] flex items-center justify-center rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-[#1d1d1f] transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${dashboardLoading ? 'animate-spin text-[#0071e3]' : ''}`} />
            </button>

            <div ref={profileRef} className="relative">
              <button
                type="button"
                onClick={() => setIsProfileOpen((o) => !o)}
                aria-expanded={isProfileOpen}
                aria-label="Administrator profile menu"
                className="min-h-[42px] sm:min-h-[38px] px-2.5 sm:px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <span className="w-6 h-6 rounded-full bg-[#1d1d1f] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                  <User className="w-3.5 h-3.5" aria-hidden="true" />
                </span>
                <span className="hidden sm:inline text-xs font-medium text-[#1d1d1f] whitespace-nowrap">
                  Super Admin
                </span>
              </button>

              <AnimatePresence>
                {isProfileOpen && (
                  <motion.div
                    variants={dropdownVariants}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="absolute right-0 mt-2 w-64 rounded-2xl bg-white border border-black/[0.08] shadow-xl overflow-hidden z-40"
                  >
                    <div className="px-4 py-3 border-b border-black/[0.06]">
                      <p className="text-xs font-semibold text-[#1d1d1f] truncate">
                        OVELIS Administrator
                      </p>
                      <p className="text-[11px] text-[#6e6e73] truncate mt-0.5">
                        {verifiedAdmin.email}
                      </p>
                    </div>
                    <div className="p-1.5 space-y-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => handleSelectSection('settings')}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#f5f5f7] text-[#1d1d1f] font-medium cursor-pointer"
                      >
                        Admin Session &amp; Connection
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectSection('security')}
                        className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#f5f5f7] text-[#1d1d1f] font-medium cursor-pointer"
                      >
                        Security &amp; Audit Logs
                      </button>
                      <div className="my-1 border-t border-black/[0.06]" />
                      <a
                        href="/"
                        onClick={handleExitClick}
                        className="w-full px-3 py-2 rounded-xl hover:bg-[#f5f5f7] text-[#0071e3] font-medium flex items-center justify-between"
                      >
                        <span>Return to OVELIS</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        disabled={signingOut}
                        className="w-full px-3 py-2 rounded-xl hover:bg-[#fef2f2] text-[#c92a2a] font-medium flex items-center justify-between cursor-pointer disabled:opacity-50"
                      >
                        <span>{signingOut ? 'Signing Out...' : 'Sign Out'}</span>
                        <LogOut className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeSection}
              initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
              transition={{
                duration: prefersReducedMotion ? 0 : 0.22,
                ease: MOTION_EASINGS.fluid
              }}
            >
              {renderSection()}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
    </div>
  );
};
