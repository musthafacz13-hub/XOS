import React from 'react';
import { BarChart3, Download } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { AdminDashboardPayload } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState
} from '../components/AdminPrimitives';

interface AnalyticsScreenProps {
  data: AdminDashboardPayload | null;
  loading: boolean;
  error: string | null;
  windowDays: 7 | 30 | 90;
  onChangeWindowDays: (days: 7 | 30 | 90) => void;
  onRetry: () => void;
  onAuditExport: (format: 'json' | 'csv') => void;
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export const AnalyticsScreen: React.FC<AnalyticsScreenProps> = ({
  data,
  loading,
  error,
  windowDays,
  onChangeWindowDays,
  onRetry,
  onAuditExport
}) => {
  if (loading && !data) {
    return <AdminLoadingState label="Loading live analytics series from Supabase..." />;
  }

  if (error && !data) {
    return <AdminErrorState message={error} onRetry={onRetry} />;
  }

  if (!data) {
    return (
      <AdminEmptyState
        icon={<BarChart3 className="w-5 h-5" />}
        title="No analytics data available"
        description="Unable to load live Supabase analytics."
        actionLabel="Retry"
        onAction={onRetry}
      />
    );
  }

  const handleExportCsv = () => {
    const header = 'date,registrations,active_users,expenses,incomes,ai_messages';
    const rows = data.dailySeries.map(
      (p) => `${p.date},${p.registrations},${p.activeUsers},${p.expenses},${p.incomes},${p.aiMessages}`
    );
    downloadTextFile(
      `ovelis-admin-analytics-${windowDays}d.csv`,
      [header, ...rows].join('\n'),
      'text/csv;charset=utf-8'
    );
    onAuditExport('csv');
  };

  const handleExportJson = () => {
    downloadTextFile(
      `ovelis-admin-analytics-${windowDays}d.json`,
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          windowDays: data.windowDays,
          users: data.users,
          activity: data.activity,
          dailySeries: data.dailySeries
        },
        null,
        2
      ),
      'application/json'
    );
    onAuditExport('json');
  };

  return (
    <div className="space-y-6">
      {/* Controls & Real Exports */}
      <div className="rounded-2xl border border-black/[0.08] bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[#6e6e73]">Window:</span>
          <div className="inline-flex rounded-xl bg-[#f5f5f7] p-1 border border-black/[0.06]">
            {([7, 30, 90] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => onChangeWindowDays(days)}
                className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  windowDays === days
                    ? 'bg-white text-[#1d1d1f] shadow-2xs'
                    : 'text-[#6e6e73] hover:text-[#1d1d1f]'
                }`}
              >
                Last {days} days
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="min-h-[38px] px-3.5 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
              User Registrations &amp; Sign-Ins ({windowDays}d)
            </h2>
            <p className="text-xs text-[#6e6e73]">
              Daily new account sign-ups vs active user sign-ins from auth.users.
            </p>
          </div>
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.dailySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v) => String(v).slice(5)}
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={16}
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
                <Line
                  type="monotone"
                  dataKey="activeUsers"
                  name="Active Users"
                  stroke="#0071e3"
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="registrations"
                  name="New Registrations"
                  stroke="#1f7a4c"
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
              Financial &amp; OVELIS AI Volume ({windowDays}d)
            </h2>
            <p className="text-xs text-[#6e6e73]">
              Daily created records across expenses, incomes, and ai_messages.
            </p>
          </div>
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.dailySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(v) => String(v).slice(5)}
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={16}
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
        </section>
      </div>

      {/* Breakdown Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
          <h3 className="text-[15px] font-semibold text-[#1d1d1f]">Auth Providers</h3>
          {data.users.providers.length === 0 ? (
            <p className="text-xs text-[#6e6e73]">No registered users yet.</p>
          ) : (
            <div className="divide-y divide-black/[0.06] text-xs">
              {data.users.providers.map((p) => (
                <div key={p.provider} className="py-2.5 flex items-center justify-between">
                  <span className="capitalize font-medium text-[#1d1d1f]">{p.provider}</span>
                  <span className="font-mono tabular-nums text-[#6e6e73]">
                    {p.count.toLocaleString()} users
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
          <h3 className="text-[15px] font-semibold text-[#1d1d1f]">Workspace Table Totals</h3>
          <div className="divide-y divide-black/[0.06] text-xs">
            <div className="py-2 flex items-center justify-between">
              <span className="text-[#6e6e73]">Goals</span>
              <span className="font-mono tabular-nums text-[#1d1d1f]">
                {data.activity.goalsCount.toLocaleString()}
              </span>
            </div>
            <div className="py-2 flex items-center justify-between">
              <span className="text-[#6e6e73]">Savings Goals</span>
              <span className="font-mono tabular-nums text-[#1d1d1f]">
                {data.activity.savingsGoalsCount.toLocaleString()}
              </span>
            </div>
            <div className="py-2 flex items-center justify-between">
              <span className="text-[#6e6e73]">Debt Records</span>
              <span className="font-mono tabular-nums text-[#1d1d1f]">
                {data.activity.debtsCount.toLocaleString()}
              </span>
            </div>
            <div className="py-2 flex items-center justify-between">
              <span className="text-[#6e6e73]">Attendance Records</span>
              <span className="font-mono tabular-nums text-[#1d1d1f]">
                {data.activity.attendanceCount.toLocaleString()}
              </span>
            </div>
            <div className="py-2 flex items-center justify-between">
              <span className="text-[#6e6e73]">Notes</span>
              <span className="font-mono tabular-nums text-[#1d1d1f]">
                {data.activity.notesCount.toLocaleString()}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
