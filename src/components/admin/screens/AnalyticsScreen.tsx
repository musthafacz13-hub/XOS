import React, { useState } from 'react';
import { BarChart3, Check, Download } from 'lucide-react';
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
import {
  ACCENT_BUTTON_CLASS,
  MetricCard,
  SELECT_CLASS,
  SectionCard,
  SegmentedControl
} from '../../ui';
import { PLACEHOLDER_ANALYTICS_CADENCE, PreviewDataMode } from '../adminTypes';
import { AdminEmptyState, AdminPlaceholderNotice } from '../components/AdminPrimitives';

interface AnalyticsScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
}

const CADENCE_OPTIONS = [
  { id: 'daily' as const, label: 'Daily' },
  { id: 'weekly' as const, label: 'Weekly' },
  { id: 'monthly' as const, label: 'Monthly' }
];

const AI_LANGUAGE_SPLIT = [
  { label: 'Malayalam (ml-IN)', share: 48, requests: '6,365 (Sample)' },
  { label: 'English (en-IN)', share: 37, requests: '4,906 (Sample)' },
  { label: 'Auto / Mixed Manglish', share: 15, requests: '1,989 (Sample)' }
];

export const AnalyticsScreen: React.FC<AnalyticsScreenProps> = ({
  dataMode,
  onChangeDataMode
}) => {
  const [cadence, setCadence] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv');
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const series = PLACEHOLDER_ANALYTICS_CADENCE[cadence];

  const handleDownloadSampleExport = () => {
    const filename = `ovelis-admin-analytics-sample-${cadence}.${exportFormat}`;
    const payload =
      exportFormat === 'json'
        ? JSON.stringify(
            {
              notice: 'Phase 1 UI Placeholder Dataset — Not production telemetry',
              cadence,
              series
            },
            null,
            2
          )
        : [
            'period,active_users_sample,ai_requests_sample,ledger_entries_sample',
            ...series.map((row) => `${row.label},${row.active},${row.ai},${row.entries}`)
          ].join('\n');

    const blob = new Blob([payload], {
      type: exportFormat === 'json' ? 'application/json' : 'text/csv;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    setExportFeedback(`Downloaded sample ${exportFormat.toUpperCase()} preview (${filename}).`);
  };

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="Analytics & Reports"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <AdminEmptyState
          icon={<BarChart3 className="w-5 h-5" />}
          title="No analytics reports generated"
          description="Growth cohorts and cadence aggregations will render once Phase 2 server analytics pipelines are enabled."
          actionLabel="Load sample analytics preview"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="Analytics & Reports"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      {/* Controls Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <SegmentedControl
          options={CADENCE_OPTIONS}
          value={cadence}
          onChange={setCadence}
          ariaLabel="Analytics cadence"
        />

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as 'csv' | 'json')}
            aria-label="Export format"
            className={`${SELECT_CLASS} w-auto min-w-[110px]`}
          >
            <option value="csv">CSV File</option>
            <option value="json">JSON File</option>
          </select>
          <button
            type="button"
            onClick={handleDownloadSampleExport}
            className={ACCENT_BUTTON_CLASS}
          >
            <Download className="w-4 h-4" />
            <span>Export Sample Data</span>
          </button>
        </div>
      </div>

      {exportFeedback && (
        <div className="rounded-xl border border-[#1f7a4c]/20 bg-[#eaf6ef] px-3.5 py-2.5 flex items-center gap-2 text-xs text-[#1f7a4c] font-medium">
          <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{exportFeedback}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <MetricCard
          label="Peak Active Window (Sample)"
          value={series[series.length - 1]?.active ?? 0}
          sublabel={`Selected cadence · ${cadence}`}
        />
        <MetricCard
          label="AI Volume in Window (Sample)"
          value={series.reduce((sum, item) => sum + item.ai, 0).toLocaleString()}
          tone="accent"
          sublabel="Combined text + voice turns"
        />
        <MetricCard
          label="Ledger Entries Logged (Sample)"
          value={series.reduce((sum, item) => sum + item.entries, 0).toLocaleString()}
          sublabel="Expenses, income & attendance"
        />
      </div>

      {/* Growth & Cadence Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <SectionCard
          title="User Growth & Active Cohort"
          subtitle={`Placeholder ${cadence} active workspace trend`}
          className="lg:col-span-6"
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="adminAnalyticsActive" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#1d1d1f" stopOpacity={0.14} />
                    <stop offset="95%" stopColor="#1d1d1f" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="label"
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
                    fontSize: 12
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="active"
                  name="Active Workspaces (Sample)"
                  stroke="#1d1d1f"
                  strokeWidth={2}
                  fill="url(#adminAnalyticsActive)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard
          title="AI Usage vs Ledger Activity"
          subtitle={`Placeholder ${cadence} AI turns compared with manual records`}
          className="lg:col-span-6"
        >
          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <CartesianGrid stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="label"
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
                    fontSize: 12
                  }}
                />
                <Bar
                  dataKey="entries"
                  name="Ledger Records (Sample)"
                  fill="#1d1d1f"
                  radius={[6, 6, 0, 0]}
                />
                <Bar
                  dataKey="ai"
                  name="OVELIS AI Turns (Sample)"
                  fill="#0071e3"
                  radius={[6, 6, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      {/* Language Breakdown */}
      <SectionCard
        title="OVELIS AI Language Distribution"
        subtitle="Sample distribution across supported voice and chat locales"
      >
        <div className="space-y-4">
          {AI_LANGUAGE_SPLIT.map((item) => (
            <div key={item.label} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#1d1d1f]">{item.label}</span>
                <span className="font-mono tabular-nums text-[#6e6e73]">
                  {item.requests} · {item.share}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#f5f5f7] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#0071e3]"
                  style={{ width: `${item.share}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </SectionCard>
    </div>
  );
};
