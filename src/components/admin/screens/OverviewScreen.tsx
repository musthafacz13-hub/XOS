import React from 'react';
import {
  Activity,
  ArrowRight,
  Cpu,
  Database,
  Receipt,
  UserPlus,
  Users,
  Wallet
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { AdminDashboardPayload, AdminSectionId } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface OverviewScreenProps {
  data: AdminDashboardPayload | null;
  loading: boolean;
  error: string | null;
  windowDays: 7 | 30 | 90;
  onChangeWindowDays: (days: 7 | 30 | 90) => void;
  onRetry: () => void;
  onNavigateSection: (section: AdminSectionId) => void;
}

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[1]}/${parts[2]}`;
}

function formatDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatCurrencyAmount(amount: number, currency: string): string {
  if (!currency || currency === 'UNSPECIFIED') {
    return amount.toLocaleString();
  }
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 2
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

export const OverviewScreen: React.FC<OverviewScreenProps> = ({
  data,
  loading,
  error,
  windowDays,
  onChangeWindowDays,
  onRetry,
  onNavigateSection
}) => {
  if (loading && !data) {
    return <AdminLoadingState label="Querying live Supabase metrics for Overview..." />;
  }

  if (error && !data) {
    return <AdminErrorState message={error} onRetry={onRetry} />;
  }

  if (!data) {
    return (
      <AdminEmptyState
        icon={<Database className="w-5 h-5" />}
        title="No overview data returned"
        description="Live Supabase metrics are currently unavailable."
        actionLabel="Retry"
        onAction={onRetry}
      />
    );
  }

  const series = data.dailySeries || [];
  const hasAnyChartActivity = series.some(
    (p) =>
      p.registrations > 0 ||
      p.activeUsers > 0 ||
      p.expenses > 0 ||
      p.incomes > 0 ||
      p.aiMessages > 0
  );

  return (
    <div className="space-y-6">
      {error && (
        <AdminErrorState title="Refresh warning" message={error} onRetry={onRetry} />
      )}

      {/* Primary KPI Strip */}
      <section aria-label="Core Platform Metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Total Registered Users</span>
            <Users className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          <div className="text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] font-mono tabular-nums text-[#1d1d1f]">
            {data.users.totalUsers.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.users.verifiedUsers.toLocaleString()} verified email accounts
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Active Users (30d)</span>
            <Activity className="w-4 h-4 text-[#1f7a4c]" aria-hidden="true" />
          </div>
          <div className="text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] font-mono tabular-nums text-[#1d1d1f]">
            {data.users.activeUsers30d.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.users.activeUsers7d.toLocaleString()} signed in over last 7 days
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>New Registrations (30d)</span>
            <UserPlus className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          <div className="text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] font-mono tabular-nums text-[#1d1d1f]">
            {data.users.newUsers30d.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.users.newUsersToday.toLocaleString()} today · {data.users.newUsers7d.toLocaleString()} past 7d
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>OVELIS AI Messages</span>
            <Cpu className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          <div className="text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] font-mono tabular-nums text-[#1d1d1f]">
            {data.activity.aiMessagesCount.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.activity.aiConversationsCount.toLocaleString()} conversations ·{' '}
            {data.activity.aiMessagesLast30dCount.toLocaleString()} in 30d
          </p>
        </div>
      </section>

      {/* Financial & Workspace Record Activity */}
      <section aria-label="Financial Record Activity" className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Expenses Activity</span>
            <Receipt className="w-4 h-4 text-[#6e6e73]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#1d1d1f]">
            {data.activity.expensesCount.toLocaleString()} entries
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.activity.expensesLast30dCount.toLocaleString()} created in the last 30 days
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Income Activity</span>
            <Wallet className="w-4 h-4 text-[#1f7a4c]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#1d1d1f]">
            {data.activity.incomesCount.toLocaleString()} entries
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.activity.incomesLast30dCount.toLocaleString()} created in the last 30 days
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Ledger Totals by Currency</span>
            <Database className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          {data.activity.currencyTotals.length === 0 ? (
            <p className="text-xs text-[#6e6e73] pt-1">No expense or income entries recorded yet.</p>
          ) : (
            <div className="space-y-1.5 pt-1">
              {data.activity.currencyTotals.slice(0, 3).map((row) => (
                <div
                  key={row.currency}
                  className="flex items-center justify-between text-xs border-b border-black/[0.04] pb-1 last:border-0 last:pb-0"
                >
                  <span className="font-mono font-semibold text-[#1d1d1f]">{row.currency}</span>
                  <span className="font-mono tabular-nums text-[#6e6e73]">
                    Exp {formatCurrencyAmount(row.expenseTotal, row.currency)} · Inc{' '}
                    {formatCurrencyAmount(row.incomeTotal, row.currency)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Usage Analytics Charts */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
              Platform Activity Trends ({windowDays}d)
            </h2>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Real UTC daily counts from Supabase auth.users, expenses, incomes, and ai_messages.
            </p>
          </div>
          <div
            role="group"
            aria-label="Chart timeframe"
            className="inline-flex rounded-xl bg-[#f5f5f7] p-1 border border-black/[0.06]"
          >
            {([7, 30, 90] as const).map((daysOption) => (
              <button
                key={daysOption}
                type="button"
                onClick={() => onChangeWindowDays(daysOption)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  windowDays === daysOption
                    ? 'bg-white text-[#1d1d1f] shadow-2xs'
                    : 'text-[#6e6e73] hover:text-[#1d1d1f]'
                }`}
              >
                {daysOption}d
              </button>
            ))}
          </div>
        </div>

        {!hasAnyChartActivity ? (
          <div className="py-10 text-center text-xs text-[#6e6e73] bg-[#fbfbfd] rounded-xl border border-black/[0.05]">
            No activity recorded in the last {windowDays} days across users, ledger entries, or AI messages.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#1d1d1f]">
                Sign-Ins &amp; New Registrations
              </div>
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={series}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tickFormatter={formatShortDate}
                      tick={{ fontSize: 11, fill: '#86868b' }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={18}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: '#86868b' }}
                      axisLine={false}
                      tickLine={false}
                      width={32}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#ffffff',
                        borderColor: 'rgba(0,0,0,0.08)',
                        borderRadius: '12px',
                        fontSize: '12px'
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="activeUsers"
                      name="Active Sign-Ins"
                      stroke="#0071e3"
                      fill="#e8f2ff"
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="registrations"
                      name="Registrations"
                      stroke="#1f7a4c"
                      fill="#eaf6ef"
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[#1d1d1f]">
                Ledger Entries &amp; OVELIS AI Messages
              </div>
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={series}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tickFormatter={formatShortDate}
                      tick={{ fontSize: 11, fill: '#86868b' }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={18}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: '#86868b' }}
                      axisLine={false}
                      tickLine={false}
                      width={32}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#ffffff',
                        borderColor: 'rgba(0,0,0,0.08)',
                        borderRadius: '12px',
                        fontSize: '12px'
                      }}
                    />
                    <Bar dataKey="expenses" name="Expenses" fill="#1d1d1f" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="incomes" name="Incomes" fill="#1f7a4c" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="aiMessages" name="AI Messages" fill="#0071e3" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Recent Activity & Live System Connection */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 rounded-2xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-black/[0.06] flex items-center justify-between">
            <div>
              <h2 className="text-[15px] font-semibold text-[#1d1d1f]">Recent Platform Activity</h2>
              <p className="text-xs text-[#6e6e73] mt-0.5">
                Live chronological events across auth, ledger records, AI, and admin audit logs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection('security')}
              className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Audit Logs</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {data.recentActivity.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-[#6e6e73]">
              No recent user or system activity found in Supabase yet.
            </div>
          ) : (
            <div className="divide-y divide-black/[0.06]">
              {data.recentActivity.map((item) => (
                <div
                  key={item.id}
                  className="px-5 py-3 flex items-center justify-between gap-4 text-xs hover:bg-[#fbfbfd] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#1d1d1f] truncate">{item.actor}</span>
                      <span className="text-[11px] text-[#0071e3] font-medium shrink-0">
                        {item.module}
                      </span>
                    </div>
                    <p className="text-[#6e6e73] truncate mt-0.5">{item.action}</p>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-[#86868b] shrink-0">
                    {formatDateTime(item.occurredAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-black/[0.08] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-black/[0.06]">
            <h2 className="text-[15px] font-semibold text-[#1d1d1f]">System Connection Status</h2>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Verified backend and schema status.
            </p>
          </div>

          <div className="divide-y divide-black/[0.06] text-xs">
            <div className="px-5 py-3.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[#1d1d1f]">Supabase Database</span>
              <AdminStatusLabel
                label={data.connection.supabaseConnected ? 'Connected' : 'Disconnected'}
                tone={data.connection.supabaseConnected ? 'positive' : 'danger'}
              />
            </div>
            <div className="px-5 py-3.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[#1d1d1f]">Admin Authorization</span>
              <AdminStatusLabel
                label={
                  data.connection.verificationSource === 'server_directory'
                    ? 'Server Directory'
                    : 'PostgreSQL RBAC'
                }
                tone="positive"
              />
            </div>
            <div className="px-5 py-3.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[#1d1d1f]">OVELIS AI Gateway</span>
              <AdminStatusLabel
                label={
                  data.aiStatus.aiConfigured
                    ? `Ready (${data.aiStatus.primaryProvider})`
                    : 'Unconfigured'
                }
                tone={data.aiStatus.aiConfigured ? 'positive' : 'warning'}
              />
            </div>
            <div className="px-5 py-3.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[#1d1d1f]">Subscriptions Schema</span>
              <AdminStatusLabel
                label={data.capabilities.subscriptionsAvailable ? 'Available' : 'Not Configured'}
                tone={data.capabilities.subscriptionsAvailable ? 'positive' : 'neutral'}
              />
            </div>
            <div className="px-5 py-3.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[#1d1d1f]">Other Modules</span>
              <span className="font-mono text-[#6e6e73] text-[11px]">
                {data.activity.notesCount} notes · {data.activity.attendanceCount} attendance
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
