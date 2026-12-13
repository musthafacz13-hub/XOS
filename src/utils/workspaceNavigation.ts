import type { ActiveTab } from '../components/layout/Sidebar';

export const VALID_WORKSPACE_TABS: readonly ActiveTab[] = [
  'dashboard',
  'goals',
  'expenses',
  'income',
  'debt',
  'attendance',
  'salary',
  'savings',
  'reports',
  'notes',
  'calculator',
  'ai-agent',
  'settings'
] as const;

const VALID_WORKSPACE_TAB_SET = new Set<string>(VALID_WORKSPACE_TABS);

export function isValidWorkspaceTab(value: string | null | undefined): value is ActiveTab {
  if (!value) return false;
  return VALID_WORKSPACE_TAB_SET.has(value.trim().toLowerCase());
}

export function resolveWorkspaceTabFromSearch(search: string): ActiveTab {
  if (!search) return 'dashboard';
  const normalizedSearch = search.startsWith('?') ? search : `?${search}`;
  const rawTab = new URLSearchParams(normalizedSearch).get('tab');
  const candidate = rawTab ? rawTab.trim().toLowerCase() : '';
  return isValidWorkspaceTab(candidate) ? candidate : 'dashboard';
}

export function buildWorkspaceTabUrl(
  search: string,
  tab: ActiveTab,
  pathname: string = '/'
): string {
  const normalizedSearch = search ? (search.startsWith('?') ? search : `?${search}`) : '';
  const params = new URLSearchParams(normalizedSearch);
  if (tab === 'dashboard') {
    params.delete('tab');
  } else {
    params.set('tab', tab);
  }
  const queryString = params.toString();
  const basePath = pathname && pathname.startsWith('/') ? pathname : '/';
  return queryString ? `${basePath}?${queryString}` : basePath;
}

export const WORKSPACE_TAB_LABELS: Record<ActiveTab, string> = {
  dashboard: 'Dashboard',
  goals: 'Goals & Savings',
  expenses: 'Expenses',
  income: 'Income',
  debt: 'Debt',
  attendance: 'Work Attendance',
  salary: 'Salary Management',
  savings: 'Goals & Savings',
  reports: 'Reports & Analytics',
  notes: 'Notes',
  calculator: 'Calculator',
  'ai-agent': 'OVELIS AI',
  settings: 'Settings'
};
