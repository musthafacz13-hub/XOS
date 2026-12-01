import React, { useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Cpu,
  Server,
  UserPlus,
  Users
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
import { MetricCard, SectionCard, SegmentedControl } from '../../ui';
import {
  AdminSectionId,
  PLACEHOLDER_OVERVIEW_SERIES,
  PLACEHOLDER_RECENT_ACTIVITY,
  PLACEHOLDER_SERVICES,
  PreviewDataMode
} from '../adminTypes';
import {
  AdminEmptyState,
  AdminPlaceholderNotice,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface OverviewScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
  onNavigateSection: (section: AdminSectionId) => void;
}

const TIMEFRAME_OPTIONS = [
  { id: '7d' as const, label: '7 Days' },
  { id: '30d' as const, label: '30 Days' },
  { id: '90d' as const, label: '90 Days' }
];

export const OverviewScreen: React.FC<OverviewScreenProps> = ({
  dataMode,
  onChangeDataMode,
  onNavigateSection
}) => {
  const [timeframe, setTimeframe] = useState<'7d' | '30d' | '90d'>('7d');

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="Overview"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricCard label="Total Users" value="—" sublabel="Unconnected in Phase 1" />
          <MetricCard label="Active Users" value="—" sublabel="Unconnected in Phase 1" />
          <MetricCard label="New Registrations" value="—" sublabel="Unconnected in Phase 1" />
          <MetricCard label="AI Requests" value="—" sublabel="Unconnected in Phase 1" />
        </div>
        <AdminEmptyState
          icon={<BarChart3 className="w-5 h-5" />}
          title="No telemetry stream connected yet"
          description="Connect Phase 2 admin aggregation endpoints to populate real user counts, usage analytics charts, recent events, and system probes."
          actionLabel="Load sample UI preview"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  const series = PLACEHOLDER_OVERVIEW_SERIES[timeframe];

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="Overview"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <MetricCard
          label="Total Users (Sample)"
          value="780"
          sublabel={
            <span className="inline-flex items-center gap-1.5 text-[#1f7a4c]">
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Placeholder baseline · +12.4% vs prior window</span>
            </span>
          }
        />
        <MetricCard
          label="Active Users (Sample)"
          value="248"
          tone="accent"
          sublabel={
            <span className="inline-flex items-center gap-1.5 text-[#6e6e73]">
              <Activity className="w-3.5 h-3.5 text-[#0071e3]" aria-hidden="true" />
              <span>31.8% sample DAU / Total ratio</span>
            </span>
          }
        />
        <MetricCard
          label="New Registrations (Sample)"
          value="74"
          sublabel={
            <span className="inline-flex items-center gap-1.5 text-[#6e6e73]">
              <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Placeholder 30-day signup volume</span>
            </span>
          }
        />
        <MetricCard
          label="OVELIS AI Requests (Sample)"
          value="13,260"
          sublabel={
            <span className="inline-flex items-center gap-1.5 text-[#6e6e73]">
              <Cpu className="w-3.5 h-3.5 text-[#0071e3]" aria-hidden="true" />
              <span>Text &amp; bilingual voice pipeline preview</span>
            </span>
          }
        />
      </div>

      {/* Usage Analytics Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <SectionCard
          title="Workspace & AI Usage Trend"
          subtitle="Sample daily active users and OVELIS AI requests (design placeholder series)"
          action={
            <SegmentedControl
              options={TIMEFRAME_OPTIONS}
              value={timeframe}
              onChange={setTimeframe}
              ariaLabel="Overview chart timeframe"
            />
          }
          className="lg:col-span-8"
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="adminOverviewAiGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0071e3" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#0071e3" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 12,
                    border: '1px solid rgba(0,0,0,0.08)',
                    boxShadow: '0 8px 24px rgba(0,0,0,0.08)',
                    fontSize: 12
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="aiRequests"
                  name="AI Requests (Sample)"
                  stroke="#0071e3"
                  strokeWidth={2}
                  fill="url(#adminOverviewAiGrad)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard
          title="Registrations vs Active Cohort"
          subtitle="Sample comparison across selected window"
          className="lg:col-span-4"
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 12,
                    border: '1px solid rgba(0,0,0,0.08)',
                    boxShadow: '0 8px 24px rgba(0,0,0,0.08)',
                    fontSize: 12
                  }}
                />
                <Bar
                  dataKey="activeUsers"
                  name="Active Users (Sample)"
                  fill="#1d1d1f"
                  radius={[6, 6, 0, 0]}
                />
                <Bar
                  dataKey="registrations"
                  name="New Signups (Sample)"
                  fill="#0071e3"
                  radius={[6, 6, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      {/* Recent Activity & System Status */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <SectionCard
          title="Recent Platform Activity"
          subtitle="Placeholder event stream illustrating operator audit & user actions"
          action={
            <button
              type="button"
              onClick={() => onNavigateSection('security')}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0071e3] hover:text-[#0077ed] cursor-pointer"
            >
              <span>View Audit Logs</span>
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          }
          padding="none"
          className="lg:col-span-7"
        >
          <div className="divide-y divide-black/[0.06]">
            {PLACEHOLDER_RECENT_ACTIVITY.map((event) => (
              <div
                key={event.id}
                className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-[#fbfbfd] transition-colors"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-[13px] font-medium text-[#1d1d1f] truncate">
                    {event.action}
                  </p>
                  <p className="text-xs text-[#6e6e73] flex flex-wrap items-center gap-1.5">
                    <span>{event.actor}</span>
                    <span aria-hidden="true">·</span>
                    <span>{event.module}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[#86868b]">
                      {event.timestamp}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateSection(event.targetSection)}
                  className="self-start sm:self-center text-xs font-medium text-[#0071e3] hover:text-[#0077ed] whitespace-nowrap shrink-0 cursor-pointer py-1"
                >
                  Open screen
                </button>
              </div>
            ))}
          </div>
        </SectionCard>

        <SectionCard
          title="System Status"
          subtitle="Service layout rows — health probes intentionally unconnected in Phase 1"
          action={
            <span className="inline-flex items-center gap-1 text-xs text-[#86868b]">
              <Server className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Phase 1</span>
            </span>
          }
          padding="none"
          className="lg:col-span-5"
        >
          <div className="divide-y divide-black/[0.06]">
            {PLACEHOLDER_SERVICES.map((srv) => (
              <div
                key={srv.id}
                className="px-4 sm:px-5 py-3.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[#1d1d1f] truncate">
                    {srv.name}
                  </p>
                  <p className="text-xs text-[#6e6e73] mt-0.5">{srv.note}</p>
                </div>
                <div className="text-right shrink-0 space-y-0.5">
                  <AdminStatusLabel label={srv.status} tone="neutral" />
                  <p className="text-[11px] font-mono tabular-nums text-[#86868b]">
                    {srv.latencyMs}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </SectionCard>
      </div>
    </div>
  );
};
