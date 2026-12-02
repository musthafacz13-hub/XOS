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
    description: 'Manage subscription tiers, AI quotas, and user billing status in Supabase.'
  },
  {
    id: 'announcements',
    label: 'Announcements',
    shortLabel: 'Announce',
    category: 'platform',
    description: 'Create, publish, and manage live OVELIS workspace announcements.'
  },
  {
    id: 'support',
    label: 'Support',
    shortLabel: 'Support',
    category: 'platform',
    description: 'Triage support tickets, reply to users, and track resolution status.'
  },
  {
    id: 'security',
    label: 'Security & Audit Logs',
    shortLabel: 'Security',
    category: 'governance',
    description: 'Admin role governance and live admin_audit_logs records.'
  },
  {
    id: 'settings',
    label: 'Settings',
    shortLabel: 'Settings',
    category: 'governance',
    description: 'Verified session details, connection health, and operational platform settings.'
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

export interface AdminRoleAccount {
  id: string;
  user_id: string;
  email: string;
  role: 'super_admin' | 'admin';
  is_active: boolean;
  assigned_by?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AdminAnnouncement {
  id: string;
  title: string;
  body: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  audience: 'all' | 'authenticated' | 'new_users';
  is_published: boolean;
  starts_at?: string | null;
  ends_at?: string | null;
  created_by_email?: string;
  created_at: string;
  updated_at?: string;
}

export interface SupportTicketItem {
  id: string;
  user_id: string;
  user_email: string;
  subject: string;
  category: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  resolved_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupportTicketMessage {
  id: string;
  ticket_id: string;
  sender_user_id: string;
  sender_role: 'user' | 'admin';
  sender_email: string;
  message: string;
  created_at: string;
}

export interface SubscriptionPlanItem {
  id: string;
  code: string;
  name: string;
  description: string;
  price_monthly: number;
  price_yearly: number;
  currency: string;
  ai_monthly_limit: number;
  features: string[];
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at?: string;
}

export interface UserSubscriptionItem {
  id: string;
  user_id: string;
  user_email: string;
  plan_id: string;
  status: 'active' | 'trialing' | 'past_due' | 'canceled';
  billing_cycle: 'monthly' | 'yearly';
  current_period_start?: string;
  current_period_end?: string | null;
  cancel_at_period_end: boolean;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface AdminPlatformSettings {
  maintenance_mode: boolean;
  allow_new_signups: boolean;
  ai_assistant_enabled: boolean;
  support_email: string;
  audit_retention_days: number;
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
    debtsCount?: number;
  };
  dailySeries: AdminDailySeriesPoint[];
  recentActivity: AdminRecentActivityItem[];
  capabilities: {
    subscriptionsAvailable: boolean;
    aiLatencyTelemetryAvailable: boolean;
    supportTicketsAvailable: boolean;
    announcementsAvailable: boolean;
    settingsAvailable?: boolean;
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
