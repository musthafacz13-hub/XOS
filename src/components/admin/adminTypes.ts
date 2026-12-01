/**
 * OVELIS Admin Console — Phase 1 Frontend UI Types & Clearly Identified Design Placeholders.
 * NOTE: All records below are static frontend design placeholders for UI layout preview only.
 * Zero live Supabase queries, user data, or backend API calls are connected in Phase 1.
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

export type PreviewDataMode = 'sample' | 'empty';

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
    description: 'Platform KPIs, usage trends, recent events, and service health.'
  },
  {
    id: 'users',
    label: 'User Management',
    shortLabel: 'Users',
    category: 'core',
    description: 'Account directory, status inspection, activity overview, and pagination.'
  },
  {
    id: 'analytics',
    label: 'Analytics & Reports',
    shortLabel: 'Analytics',
    category: 'core',
    description: 'User growth cohorts, cadence activity, AI volume, and export tools.'
  },
  {
    id: 'ai',
    label: 'OVELIS AI',
    shortLabel: 'OVELIS AI',
    category: 'platform',
    description: 'Model routing, provider telemetry, latency profiles, and error summaries.'
  },
  {
    id: 'plans',
    label: 'Plans & Subscriptions',
    shortLabel: 'Plans',
    category: 'platform',
    description: 'Free and Pro plan limits, comparison matrix, and workspace billing state.'
  },
  {
    id: 'announcements',
    label: 'Announcements',
    shortLabel: 'Announce',
    category: 'platform',
    description: 'Compose product updates, manage draft/published states, and inspect history.'
  },
  {
    id: 'support',
    label: 'Support',
    shortLabel: 'Support',
    category: 'platform',
    description: 'Support queue triage, priority filters, and ticket conversation details.'
  },
  {
    id: 'security',
    label: 'Security & Audit Logs',
    shortLabel: 'Security',
    category: 'governance',
    description: 'Administrative actions, authentication history, security events, and RBAC matrix.'
  },
  {
    id: 'settings',
    label: 'Settings',
    shortLabel: 'Settings',
    category: 'governance',
    description: 'Platform configuration UI, operator profile, and notification rules.'
  }
];

export interface AdminNotificationItem {
  id: string;
  title: string;
  detail: string;
  timestamp: string;
  severity: 'info' | 'warning' | 'critical';
  read: boolean;
  targetSection: AdminSectionId;
}

export interface PlaceholderOverviewSeriesPoint {
  date: string;
  activeUsers: number;
  registrations: number;
  aiRequests: number;
}

export interface PlaceholderSystemService {
  id: string;
  name: string;
  region: string;
  status: 'Nominal' | 'Degraded' | 'Unconnected';
  latencyMs: string;
  note: string;
}

export interface PlaceholderActivityEvent {
  id: string;
  actor: string;
  action: string;
  module: string;
  timestamp: string;
  targetSection: AdminSectionId;
}

export type AdminUserStatus = 'Active' | 'Trial' | 'Pending' | 'Suspended';
export type AdminPlanTier = 'Free' | 'Pro';

export interface PlaceholderUserRecord {
  id: string;
  name: string;
  email: string;
  status: AdminUserStatus;
  plan: AdminPlanTier;
  registeredAt: string;
  lastActive: string;
  locale: string;
  authProvider: 'Google OAuth' | 'Email & Password' | 'Magic Link';
  modulesUsed: string[];
  monthlyAiRequests: number;
  recordsLogged: number;
}

export interface PlaceholderAnnouncement {
  id: string;
  title: string;
  summary: string;
  body: string;
  audience: 'All Users' | 'Free Tier' | 'Pro Subscribers' | 'Mobile PWA';
  placement: 'In-App Banner' | "What's New Sheet" | 'Workspace Notice';
  status: 'Published' | 'Draft' | 'Scheduled';
  updatedAt: string;
  author: string;
}

export type SupportTicketStatus = 'Open' | 'In Progress' | 'Resolved';
export type SupportTicketPriority = 'Urgent' | 'High' | 'Normal' | 'Low';

export interface SupportReply {
  id: string;
  author: string;
  role: 'user' | 'admin' | 'internal';
  message: string;
  timestamp: string;
}

export interface PlaceholderSupportTicket {
  id: string;
  subject: string;
  userName: string;
  userEmail: string;
  category: 'Sync & Data' | 'OVELIS AI' | 'Billing & Plans' | 'Account & OAuth' | 'Attendance & Salary';
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  createdAt: string;
  updatedAt: string;
  replies: SupportReply[];
}

export interface PlaceholderAuditLog {
  id: string;
  category: 'admin_action' | 'login_activity' | 'security_event';
  actor: string;
  event: string;
  target: string;
  ipPlaceholder: string;
  timestamp: string;
  outcome: 'Allowed' | 'Flagged' | 'Blocked';
}

export interface AdminPlanSpec {
  id: 'free' | 'pro';
  name: string;
  audienceLabel: string;
  monthlyPriceLabel: string;
  annualPriceLabel: string;
  activeWorkspacesPlaceholder: string;
  description: string;
  limits: {
    ledgerEntries: string;
    aiRequestsPerMonth: string;
    voiceLanguages: string;
    exports: string;
    salaryTracking: string;
    supportSla: string;
  };
}

export const PLACEHOLDER_NOTIFICATIONS: AdminNotificationItem[] = [
  {
    id: 'notif-1',
    title: 'Design preview notification',
    detail: 'Sample alert layout for support queue escalation and threshold monitoring.',
    timestamp: 'Placeholder · 12m ago',
    severity: 'warning',
    read: false,
    targetSection: 'support'
  },
  {
    id: 'notif-2',
    title: 'OVELIS AI fallback threshold check',
    detail: 'UI preview card demonstrating provider latency spike alerting.',
    timestamp: 'Placeholder · 1h ago',
    severity: 'info',
    read: false,
    targetSection: 'ai'
  },
  {
    id: 'notif-3',
    title: 'Draft announcement awaiting review',
    detail: 'Sample announcement draft saved in Phase 1 frontend state.',
    timestamp: 'Placeholder · 3h ago',
    severity: 'info',
    read: true,
    targetSection: 'announcements'
  }
];

export const PLACEHOLDER_OVERVIEW_SERIES: Record<'7d' | '30d' | '90d', PlaceholderOverviewSeriesPoint[]> = {
  '7d': [
    { date: 'Day 1', activeUsers: 184, registrations: 14, aiRequests: 612 },
    { date: 'Day 2', activeUsers: 196, registrations: 18, aiRequests: 688 },
    { date: 'Day 3', activeUsers: 210, registrations: 16, aiRequests: 734 },
    { date: 'Day 4', activeUsers: 204, registrations: 12, aiRequests: 695 },
    { date: 'Day 5', activeUsers: 229, registrations: 22, aiRequests: 842 },
    { date: 'Day 6', activeUsers: 241, registrations: 25, aiRequests: 890 },
    { date: 'Day 7', activeUsers: 248, registrations: 21, aiRequests: 915 }
  ],
  '30d': [
    { date: 'Wk 1', activeUsers: 142, registrations: 44, aiRequests: 2180 },
    { date: 'Wk 2', activeUsers: 168, registrations: 52, aiRequests: 2640 },
    { date: 'Wk 3', activeUsers: 195, registrations: 61, aiRequests: 3120 },
    { date: 'Wk 4', activeUsers: 248, registrations: 74, aiRequests: 3890 }
  ],
  '90d': [
    { date: 'Month 1', activeUsers: 112, registrations: 120, aiRequests: 6420 },
    { date: 'Month 2', activeUsers: 174, registrations: 158, aiRequests: 9840 },
    { date: 'Month 3', activeUsers: 248, registrations: 204, aiRequests: 13260 }
  ]
};

export const PLACEHOLDER_SERVICES: PlaceholderSystemService[] = [
  {
    id: 'srv-web',
    name: 'OVELIS Web Application',
    region: 'Design Preview',
    status: 'Unconnected',
    latencyMs: '— ms',
    note: 'Live uptime probes not connected in Phase 1'
  },
  {
    id: 'srv-auth',
    name: 'Supabase Auth (PKCE)',
    region: 'Design Preview',
    status: 'Unconnected',
    latencyMs: '— ms',
    note: 'Auth endpoints remain isolated from Admin UI'
  },
  {
    id: 'srv-db',
    name: 'PostgreSQL + RLS Cluster',
    region: 'Design Preview',
    status: 'Unconnected',
    latencyMs: '— ms',
    note: 'Row-level user tables are not queried here'
  },
  {
    id: 'srv-ai',
    name: 'OVELIS AI Gateway',
    region: 'Design Preview',
    status: 'Unconnected',
    latencyMs: '— ms',
    note: 'Connect Phase 2 telemetry API for live latency'
  },
  {
    id: 'srv-voice',
    name: 'Speech STT & TTS Pipeline',
    region: 'Design Preview',
    status: 'Unconnected',
    latencyMs: '— ms',
    note: 'Placeholder row for voice throughput monitoring'
  }
];

export const PLACEHOLDER_RECENT_ACTIVITY: PlaceholderActivityEvent[] = [
  {
    id: 'act-1',
    actor: 'Placeholder User #01',
    action: 'Completed onboarding & set Daily Salary rule',
    module: 'Onboarding',
    timestamp: 'Sample · 14m ago',
    targetSection: 'users'
  },
  {
    id: 'act-2',
    actor: 'Placeholder User #04',
    action: 'Submitted support request on PDF backup export',
    module: 'Support',
    timestamp: 'Sample · 48m ago',
    targetSection: 'support'
  },
  {
    id: 'act-3',
    actor: 'OVELIS AI Gateway',
    action: 'Fallback routing preview triggered (Groq -> Gemini)',
    module: 'AI Routing',
    timestamp: 'Sample · 2h ago',
    targetSection: 'ai'
  },
  {
    id: 'act-4',
    actor: 'Admin Operator (UI)',
    action: 'Saved draft release notes for OVELIS AI rebrand',
    module: 'Announcements',
    timestamp: 'Sample · 5h ago',
    targetSection: 'announcements'
  },
  {
    id: 'act-5',
    actor: 'Placeholder User #07',
    action: 'Upgraded workspace preview to Pro tier',
    module: 'Subscriptions',
    timestamp: 'Sample · 1d ago',
    targetSection: 'plans'
  }
];

export const PLACEHOLDER_USERS: PlaceholderUserRecord[] = [
  {
    id: 'USR-1001',
    name: 'Amina Rahman (Sample)',
    email: 'amina.sample@example.test',
    status: 'Active',
    plan: 'Pro',
    registeredAt: '2026-09-12',
    lastActive: 'Today · 09:14',
    locale: 'en-IN / ml-IN',
    authProvider: 'Google OAuth',
    modulesUsed: ['Expenses', 'Attendance', 'Salary', 'OVELIS AI'],
    monthlyAiRequests: 142,
    recordsLogged: 318
  },
  {
    id: 'USR-1002',
    name: 'Karthik Menon (Sample)',
    email: 'karthik.sample@example.test',
    status: 'Active',
    plan: 'Free',
    registeredAt: '2026-10-03',
    lastActive: 'Today · 08:40',
    locale: 'ml-IN',
    authProvider: 'Email & Password',
    modulesUsed: ['Expenses', 'Income', 'Debt', 'Goals'],
    monthlyAiRequests: 38,
    recordsLogged: 164
  },
  {
    id: 'USR-1003',
    name: 'Neha Nair (Sample)',
    email: 'neha.sample@example.test',
    status: 'Trial',
    plan: 'Pro',
    registeredAt: '2026-11-18',
    lastActive: 'Yesterday · 21:05',
    locale: 'en-IN',
    authProvider: 'Google OAuth',
    modulesUsed: ['Dashboard', 'Attendance', 'OVELIS AI'],
    monthlyAiRequests: 64,
    recordsLogged: 89
  },
  {
    id: 'USR-1004',
    name: 'Faisal K (Sample)',
    email: 'faisal.sample@example.test',
    status: 'Active',
    plan: 'Free',
    registeredAt: '2026-08-24',
    lastActive: '2 days ago',
    locale: 'en-IN',
    authProvider: 'Magic Link',
    modulesUsed: ['Expenses', 'Savings', 'Notes'],
    monthlyAiRequests: 19,
    recordsLogged: 412
  },
  {
    id: 'USR-1005',
    name: 'Riya Thomas (Sample)',
    email: 'riya.sample@example.test',
    status: 'Pending',
    plan: 'Free',
    registeredAt: '2026-11-29',
    lastActive: 'Never',
    locale: 'en-IN',
    authProvider: 'Email & Password',
    modulesUsed: ['Unverified'],
    monthlyAiRequests: 0,
    recordsLogged: 0
  },
  {
    id: 'USR-1006',
    name: 'Sanjay Varma (Sample)',
    email: 'sanjay.sample@example.test',
    status: 'Suspended',
    plan: 'Free',
    registeredAt: '2026-07-14',
    lastActive: '2026-11-02',
    locale: 'en-IN',
    authProvider: 'Email & Password',
    modulesUsed: ['Expenses', 'Income'],
    monthlyAiRequests: 4,
    recordsLogged: 51
  },
  {
    id: 'USR-1007',
    name: 'Divya Krishnan (Sample)',
    email: 'divya.sample@example.test',
    status: 'Active',
    plan: 'Pro',
    registeredAt: '2026-09-28',
    lastActive: 'Today · 11:02',
    locale: 'ml-IN / en-IN',
    authProvider: 'Google OAuth',
    modulesUsed: ['Expenses', 'Salary', 'Reports', 'OVELIS AI'],
    monthlyAiRequests: 195,
    recordsLogged: 520
  },
  {
    id: 'USR-1008',
    name: 'Arjun Das (Sample)',
    email: 'arjun.sample@example.test',
    status: 'Trial',
    plan: 'Pro',
    registeredAt: '2026-11-22',
    lastActive: 'Yesterday · 15:30',
    locale: 'en-IN',
    authProvider: 'Magic Link',
    modulesUsed: ['Goals', 'Savings', 'Notes', 'OVELIS AI'],
    monthlyAiRequests: 47,
    recordsLogged: 62
  }
];

export const PLACEHOLDER_ANALYTICS_CADENCE = {
  daily: [
    { label: 'Mon', active: 182, ai: 590, entries: 740 },
    { label: 'Tue', active: 195, ai: 640, entries: 810 },
    { label: 'Wed', active: 214, ai: 720, entries: 880 },
    { label: 'Thu', active: 201, ai: 685, entries: 830 },
    { label: 'Fri', active: 230, ai: 815, entries: 960 },
    { label: 'Sat', active: 242, ai: 860, entries: 1020 },
    { label: 'Sun', active: 248, ai: 915, entries: 1085 }
  ],
  weekly: [
    { label: 'Week 1', active: 390, ai: 2180, entries: 3420 },
    { label: 'Week 2', active: 432, ai: 2640, entries: 3890 },
    { label: 'Week 3', active: 478, ai: 3120, entries: 4310 },
    { label: 'Week 4', active: 524, ai: 3890, entries: 4920 }
  ],
  monthly: [
    { label: 'Aug', active: 410, ai: 5120, entries: 9800 },
    { label: 'Sep', active: 520, ai: 7450, entries: 12400 },
    { label: 'Oct', active: 645, ai: 10180, entries: 15800 },
    { label: 'Nov', active: 780, ai: 13260, entries: 19400 }
  ]
};

export const PLACEHOLDER_AI_STATS = {
  latencyTrend: [
    { window: '00:00', groqMs: 390, geminiMs: 740 },
    { window: '04:00', groqMs: 365, geminiMs: 710 },
    { window: '08:00', groqMs: 435, geminiMs: 805 },
    { window: '12:00', groqMs: 470, geminiMs: 840 },
    { window: '16:00', groqMs: 448, geminiMs: 790 },
    { window: '20:00', groqMs: 420, geminiMs: 760 }
  ],
  providers: [
    {
      name: 'Groq Inference (Primary)',
      model: 'openai/gpt-oss-20b',
      sharePct: 78,
      avgLatencyMs: 425,
      errorRatePct: 0.8,
      role: 'Primary bilingual text reasoning'
    },
    {
      name: 'Gemini (Fallback & Multimodal)',
      model: 'gemini-2.5-flash',
      sharePct: 22,
      avgLatencyMs: 780,
      errorRatePct: 0.4,
      role: 'Fallback JSON & voice TTS synthesis'
    },
    {
      name: 'Whisper STT Pipeline',
      model: 'whisper-large-v3-turbo',
      sharePct: 100,
      avgLatencyMs: 510,
      errorRatePct: 1.2,
      role: 'Malayalam & English transcription'
    }
  ],
  errors: [
    { category: 'Quota / Rate Limit (429)', count: 14, mitigation: 'Automatic fallback to Gemini' },
    { category: 'Audio Too Short / Silent', count: 29, mitigation: 'Client PCM guard intercepts early' },
    { category: 'Upstream Timeout (504)', count: 6, mitigation: 'Retryable banner with request ID' },
    { category: 'Schema Validation Mismatch', count: 4, mitigation: 'Preview card withheld safely' }
  ]
};

export const PLACEHOLDER_PLANS: AdminPlanSpec[] = [
  {
    id: 'free',
    name: 'OVELIS Free',
    audienceLabel: 'For individuals getting organized',
    monthlyPriceLabel: '₹0 / month',
    annualPriceLabel: '₹0 / year',
    activeWorkspacesPlaceholder: 'Sample: 612 workspaces',
    description: 'Core daily expense tracking, attendance calendar, daily salary computation, and personal goals.',
    limits: {
      ledgerEntries: 'Unlimited manual entries',
      aiRequestsPerMonth: '50 OVELIS AI turns / month',
      voiceLanguages: 'English & Malayalam (Standard)',
      exports: 'Local JSON & printable PDF',
      salaryTracking: 'Present · Absent · Holiday + Daily Salary',
      supportSla: 'Standard community queue'
    }
  },
  {
    id: 'pro',
    name: 'OVELIS Pro',
    audienceLabel: 'For power users & voice-first workflows',
    monthlyPriceLabel: '₹199 / month',
    annualPriceLabel: '₹1,990 / year',
    activeWorkspacesPlaceholder: 'Sample: 168 workspaces',
    description: 'High-volume bilingual voice data entry, extended saved chat threads, and priority support triage.',
    limits: {
      ledgerEntries: 'Unlimited manual + voice entries',
      aiRequestsPerMonth: '1,000 OVELIS AI turns / month',
      voiceLanguages: 'English & Malayalam (Priority TTS)',
      exports: 'Scheduled JSON + branded PDF statements',
      salaryTracking: 'Full history + add-on allowance ledger',
      supportSla: 'Priority 12-hour response target'
    }
  }
];

export const PLACEHOLDER_ANNOUNCEMENTS: PlaceholderAnnouncement[] = [
  {
    id: 'ann-1',
    title: 'Introducing OVELIS AI with Muse Identity',
    summary: 'Our voice and financial assistant has been renamed to OVELIS AI with bilingual Malayalam and English confirmation previews.',
    body: 'Ask questions or dictate expenses, income, and attendance naturally. OVELIS AI prepares an editable draft preview before any record is saved to your workspace.',
    audience: 'All Users',
    placement: "What's New Sheet",
    status: 'Published',
    updatedAt: '2026-11-30 · Sample',
    author: 'Product Team (Preview)'
  },
  {
    id: 'ann-2',
    title: 'Simplified Daily Salary & Attendance Statuses',
    summary: 'Attendance now focuses on Present (Full/Half Day), Absent, and Holiday aligned directly with your Daily Salary.',
    body: 'Configure a single Daily Salary inside Settings and track monthly earnings accurately with zero extra rate fields.',
    audience: 'All Users',
    placement: 'Workspace Notice',
    status: 'Published',
    updatedAt: '2026-11-24 · Sample',
    author: 'Product Team (Preview)'
  },
  {
    id: 'ann-3',
    title: 'Scheduled Cloud Backup Reminders',
    summary: 'Draft announcement for upcoming monthly JSON export reminders on mobile PWA.',
    body: 'We are preparing optional monthly reminders so you can archive portable JSON and PDF snapshots of your finances.',
    audience: 'Mobile PWA',
    placement: 'In-App Banner',
    status: 'Draft',
    updatedAt: '2026-12-01 · Sample',
    author: 'Admin Operator (Preview)'
  }
];

export const PLACEHOLDER_TICKETS: PlaceholderSupportTicket[] = [
  {
    id: 'TKT-2041',
    subject: 'Custom dashboard date filter start date question',
    userName: 'Amina Rahman (Sample)',
    userEmail: 'amina.sample@example.test',
    category: 'Sync & Data',
    status: 'Open',
    priority: 'High',
    createdAt: '2026-12-01 08:15',
    updatedAt: '2026-12-01 08:15',
    replies: [
      {
        id: 'rep-1',
        author: 'Amina Rahman (Sample)',
        role: 'user',
        message: 'When I pick Customize on the Dashboard, it defaults From to my account creation date. Can I export just this month too?',
        timestamp: '2026-12-01 08:15'
      }
    ]
  },
  {
    id: 'TKT-2038',
    subject: 'Malayalam voice preview confirmation for fuel expense',
    userName: 'Karthik Menon (Sample)',
    userEmail: 'karthik.sample@example.test',
    category: 'OVELIS AI',
    status: 'In Progress',
    priority: 'Normal',
    createdAt: '2026-11-30 17:40',
    updatedAt: '2026-11-30 19:10',
    replies: [
      {
        id: 'rep-2',
        author: 'Karthik Menon (Sample)',
        role: 'user',
        message: 'When dictating in Malayalam, the preview card appeared quickly. Checking if confirm works by voice as well.',
        timestamp: '2026-11-30 17:40'
      },
      {
        id: 'rep-3',
        author: 'Support Operator (Preview)',
        role: 'admin',
        message: 'Yes — saying confirm or save while the preview card is active commits it directly, or you can tap Confirm.',
        timestamp: '2026-11-30 19:10'
      }
    ]
  },
  {
    id: 'TKT-2034',
    subject: 'Google OAuth callback redirect on Safari iOS',
    userName: 'Neha Nair (Sample)',
    userEmail: 'neha.sample@example.test',
    category: 'Account & OAuth',
    status: 'Resolved',
    priority: 'Urgent',
    createdAt: '2026-11-28 11:20',
    updatedAt: '2026-11-28 14:05',
    replies: [
      {
        id: 'rep-4',
        author: 'Neha Nair (Sample)',
        role: 'user',
        message: 'Resolved after clearing private browsing state and signing in via Continue with Google again.',
        timestamp: '2026-11-28 14:05'
      }
    ]
  }
];

export const PLACEHOLDER_AUDIT_LOGS: PlaceholderAuditLog[] = [
  {
    id: 'AUD-901',
    category: 'admin_action',
    actor: 'musthafacz13@gmail.com (Preview)',
    event: 'Opened Phase 1 Admin Console UI preview',
    target: 'Route /admin',
    ipPlaceholder: 'Placeholder · Local Session',
    timestamp: '2026-12-01 02:30',
    outcome: 'Allowed'
  },
  {
    id: 'AUD-900',
    category: 'admin_action',
    actor: 'Admin Operator (Sample)',
    event: 'Saved draft announcement "Scheduled Cloud Backup Reminders"',
    target: 'ANN-3',
    ipPlaceholder: '203.0.113.14 (Sample)',
    timestamp: '2026-11-30 18:12',
    outcome: 'Allowed'
  },
  {
    id: 'AUD-899',
    category: 'login_activity',
    actor: 'Amina Rahman (Sample)',
    event: 'Completed PKCE Google OAuth session',
    target: 'USR-1001',
    ipPlaceholder: '198.51.100.42 (Sample)',
    timestamp: '2026-11-30 09:14',
    outcome: 'Allowed'
  },
  {
    id: 'AUD-898',
    category: 'security_event',
    actor: 'Unauthenticated Probe (Sample)',
    event: 'Rate-limited /api/ai/assistant request without valid token',
    target: 'AI Gateway',
    ipPlaceholder: '192.0.2.88 (Sample)',
    timestamp: '2026-11-29 23:41',
    outcome: 'Blocked'
  },
  {
    id: 'AUD-897',
    category: 'security_event',
    actor: 'Sanjay Varma (Sample)',
    event: 'Multiple failed password attempts triggered cooldown',
    target: 'USR-1006',
    ipPlaceholder: '198.51.100.91 (Sample)',
    timestamp: '2026-11-29 14:09',
    outcome: 'Flagged'
  }
];

export const ADMIN_ROLE_PERMISSIONS = [
  {
    capability: 'View Overview & Analytics',
    superAdmin: true,
    supportOperator: true,
    readOnlyAnalyst: true
  },
  {
    capability: 'Inspect User Directory & Details',
    superAdmin: true,
    supportOperator: true,
    readOnlyAnalyst: false
  },
  {
    capability: 'Modify User Account Status / Plans',
    superAdmin: true,
    supportOperator: false,
    readOnlyAnalyst: false
  },
  {
    capability: 'Configure OVELIS AI Models & Thresholds',
    superAdmin: true,
    supportOperator: false,
    readOnlyAnalyst: false
  },
  {
    capability: 'Publish & Archive Announcements',
    superAdmin: true,
    supportOperator: true,
    readOnlyAnalyst: false
  },
  {
    capability: 'Respond to Support Tickets',
    superAdmin: true,
    supportOperator: true,
    readOnlyAnalyst: false
  },
  {
    capability: 'Export Security & Audit Logs',
    superAdmin: true,
    supportOperator: false,
    readOnlyAnalyst: true
  }
];

export type AdminVerificationSource = 'server_directory' | 'database_rpc' | 'auth_metadata';

export interface VerifiedAdminSession {
  userId: string;
  email: string;
  role: 'super_admin' | 'admin';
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

