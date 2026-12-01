/**
 * OVELIS Admin Console — Production Data Contracts & Navigation Definitions.
 * Zero mock arrays or placeholder statistics exist in this module.
 */

export type AdminSectionId =
  | 'overview'
  | 'users'
  | 'analytics'
  | 'ai'
  | 'plans'
  | 'announcements'
  | 'support'
  | 'security'
  | 'settings';

export interface AdminNavItem {
  id: AdminSectionId;
  label: string;
  shortLabel: string;
  category: 'core' | 'platform' | 'governance';
  description: string;
}

export const ADMIN_NAV_ITEMS: AdminNavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    shortLabel: 'Overview',
    category: 'core',
    description: 'Live Supabase user counts, activity records, recent events, and service health.'
  },
  {
    id: 'users',
    label: 'User Management',
    shortLabel: 'Users',
    category: 'core',
    description: 'Real Supabase user directory, verification status, activity counts, and search.'
  },
  {
    id: 'analytics',
    label: 'Analytics & Reports',
    shortLabel: 'Analytics',
    category: 'core',
    description: 'Daily registrations, ledger entries, OVELIS AI usage, and live data export.'
  },
  {
    id: 'ai',
    label: 'OVELIS AI',
    shortLabel: 'OVELIS AI',
    category: 'platform',
    description: 'Live AI conversation/message counts and server provider readiness.'
  },
  {
    id: 'plans',
    label: 'Plans & Subscriptions',
    shortLabel: 'Plans',
    category: 'platform',
    description: 'Subscription and billing table availability status in Supabase.'
  },
  {
    id: 'announcements',
    label: 'Announcements',
    shortLabel: 'Announce',
    category: 'platform',
    description: 'Broadcast announcement table availability status in Supabase.'
  },
  {
    id: 'support',
    label: 'Support',
    shortLabel: 'Support',
    category: 'platform',
    description: 'Support ticket table availability status in Supabase.'
  },
  {
    id: 'security',
    label: 'Security & Audit Logs',
    shortLabel: 'Security',
    category: 'governance',
    description: 'Verified admin RBAC enforcement and live admin_audit_logs records.'
  },
  {
    id: 'settings',
    label: 'Settings',
    shortLabel: 'Settings',
    category: 'governance',
    description: 'Verified administrator identity, connection health, and schema configuration.'
  }
];

export type AdminVerificationSource = 'server_directory' | 'database_rpc';

export interface VerifiedAdminSession {
  userId: string;
  email: string;
  role: 'super_admin';
  appMetadataRole: string;
  verificationSource: AdminVerificationSource;
  verifiedAt: string;
  lastSignInAt?: string | null;
}

export interface LiveAdminAuditLog {
  id: string;
  actor_user_id: string | null;
  actor_email: string;
  action: string;
  target_type: string;
  target_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminProviderBreakdown {
  provider: string;
  count: number;
}

export interface AdminCurrencyTotal {
  currency: string;
  expenseCount: number;
  expenseTotal: number;
  incomeCount: number;
  incomeTotal: number;
}

export interface AdminAiLanguageBreakdown {
  language: string;
  count: number;
}

export interface AdminDailySeriesPoint {
  date: string;
  registrations: number;
  activeUsers: number;
  expenses: number;
  incomes: number;
  aiMessages: number;
}

export interface AdminRecentActivityItem {
  id: string;
  actor: string;
  action: string;
  module: string;
  occurredAt: string;
}

export interface AdminDashboardPayload {
  windowDays: 7 | 30 | 90;
  generatedAt: string;
  users: {
    totalUsers: number;
    verifiedUsers: number;
    activeUsers7d: number;
    activeUsers30d: number;
    newUsersToday: number;
    newUsers7d: number;
    newUsers30d: number;
    providers: AdminProviderBreakdown[];
  };
  activity: {
    expensesCount: number;
    expensesLast30dCount: number;
    incomesCount: number;
    incomesLast30dCount: number;
    currencyTotals: AdminCurrencyTotal[];
    aiConversationsCount: number;
    aiMessagesCount: number;
    aiMessagesLast30dCount: number;
    aiActiveUsersCount: number;
    aiLanguageBreakdown: AdminAiLanguageBreakdown[];
    notesCount: number;
    attendanceCount: number;
    goalsCount: number;
    savingsGoalsCount: number;
    debtsCount: number;
  };
  dailySeries: AdminDailySeriesPoint[];
  recentActivity: AdminRecentActivityItem[];
  capabilities: {
    subscriptionsAvailable: boolean;
    aiLatencyTelemetryAvailable: boolean;
    supportTicketsAvailable: boolean;
    announcementsAvailable: boolean;
  };
  aiStatus: {
    aiConfigured: boolean;
    primaryProvider: 'groq' | 'gemini' | 'unconfigured';
    fallbackConfigured: boolean;
    groqConfigured: boolean;
    geminiConfigured: boolean;
  };
  connection: {
    supabaseConnected: boolean;
    verificationSource: AdminVerificationSource;
    serviceRoleConfigured: boolean;
  };
}

export interface AdminUserItem {
  id: string;
  email: string;
  displayName: string;
  role: string;
  provider: string;
  emailConfirmed: boolean;
  isBanned: boolean;
  currency: string;
  createdAt: string;
  lastSignInAt: string | null;
  expensesCount: number;
  incomesCount: number;
  aiConversationsCount: number;
  aiMessagesCount: number;
  notesCount: number;
  attendanceCount: number;
}

export interface AdminUsersPayload {
  users: AdminUserItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  generatedAt: string;
}
