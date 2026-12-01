import React, { useState } from 'react';
import { Check, Cpu } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import {
  ACCENT_BUTTON_CLASS,
  LABEL_CLASS,
  MetricCard,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SectionCard
} from '../../ui';
import { OvelisAiLogo } from '../../ai/JarvisLogo';
import { PLACEHOLDER_AI_STATS, PreviewDataMode } from '../adminTypes';
import { AdminEmptyState, AdminPlaceholderNotice } from '../components/AdminPrimitives';

interface AiManagementScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
}

export const AiManagementScreen: React.FC<AiManagementScreenProps> = ({
  dataMode,
  onChangeDataMode
}) => {
  const [primaryModel, setPrimaryModel] = useState('openai/gpt-oss-20b');
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [defaultVoiceLocale, setDefaultVoiceLocale] = useState<'ml-IN' | 'en-IN' | 'auto'>('ml-IN');
  const [confirmationRequired, setConfirmationRequired] = useState(true);
  const [maxContextTurns, setMaxContextTurns] = useState(10);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const handleSaveConfig = (e: React.FormEvent) => {
    e.preventDefault();
    setSavedNotice(
      'Configuration updated in Phase 1 frontend preview state (production AI prompts & providers remain unchanged).'
    );
  };

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="OVELIS AI Management"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <AdminEmptyState
          icon={<Cpu className="w-5 h-5" />}
          title="No AI provider metrics connected"
          description="Live token usage, provider latency percentiles, and error logs will appear here once Phase 2 AI gateway telemetry is attached."
          actionLabel="Load sample AI management UI"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="OVELIS AI Management"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      {/* Hero Header Strip with Muse Emblem */}
      <SectionCard surface="grouped" padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <OvelisAiLogo size="md" active />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#1d1d1f]">
                OVELIS AI Orchestration Overview
              </h2>
              <p className="text-xs text-[#6e6e73]">
                Preview controls for bilingual routing, confirmation-first drafts, and latency inspection.
              </p>
            </div>
          </div>
          <span className="text-xs font-mono tabular-nums text-[#86868b]">
            Placeholder metrics · 24h window
          </span>
        </div>
      </SectionCard>

      {/* KPI Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard label="Total AI Requests (Sample)" value="13,260" tone="accent" sublabel="30d placeholder volume" />
        <MetricCard label="Median Latency (Sample)" value="425 ms" sublabel="Primary inference preview" />
        <MetricCard label="Fallback Share (Sample)" value="4.2%" sublabel="Auto-routed to Gemini" />
        <MetricCard label="Error Rate (Sample)" value="0.9%" tone="positive" sublabel="4xx + 5xx combined" />
      </div>

      {/* Latency Chart & Model Config Interface */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <SectionCard
          title="Response Latency Comparison"
          subtitle="Sample average response times in milliseconds across primary and fallback providers"
          className="lg:col-span-7"
        >
          <div className="h-[250px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={PLACEHOLDER_AI_STATS.latencyTrend} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="rgba(0,0,0,0.06)" vertical={false} />
                <XAxis
                  dataKey="window"
                  tick={{ fontSize: 11, fill: '#86868b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  unit="ms"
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
                <Line
                  type="monotone"
                  dataKey="groqMs"
                  name="Groq Primary (ms)"
                  stroke="#0071e3"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
                <Line
                  type="monotone"
                  dataKey="geminiMs"
                  name="Gemini Fallback (ms)"
                  stroke="#1d1d1f"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard
          title="Model Configuration Interface"
          subtitle="UI preview only — does not alter live API keys or runtime prompts"
          className="lg:col-span-5"
        >
          <form onSubmit={handleSaveConfig} className="space-y-4">
            <div>
              <label htmlFor="admin-primary-model" className={LABEL_CLASS}>
                Primary Text Model
              </label>
              <select
                id="admin-primary-model"
                value={primaryModel}
                onChange={(e) => {
                  setPrimaryModel(e.target.value);
                  setSavedNotice(null);
                }}
                className={SELECT_CLASS}
              >
                <option value="openai/gpt-oss-20b">Groq · openai/gpt-oss-20b</option>
                <option value="llama-3.3-70b-versatile">Groq · llama-3.3-70b-versatile</option>
                <option value="gemini-2.5-flash">Gemini · gemini-2.5-flash</option>
              </select>
            </div>

            <div>
              <label htmlFor="admin-voice-locale" className={LABEL_CLASS}>
                Default Voice Recognition Locale
              </label>
              <select
                id="admin-voice-locale"
                value={defaultVoiceLocale}
                onChange={(e) => {
                  setDefaultVoiceLocale(e.target.value as 'ml-IN' | 'en-IN' | 'auto');
                  setSavedNotice(null);
                }}
                className={SELECT_CLASS}
              >
                <option value="ml-IN">Malayalam (ml-IN)</option>
                <option value="en-IN">English India (en-IN)</option>
                <option value="auto">Auto Detect</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="admin-context-turns" className="text-xs font-medium text-[#6e6e73]">
                  Context Window Turns
                </label>
                <span className="text-xs font-mono tabular-nums font-semibold text-[#1d1d1f]">
                  {maxContextTurns} turns
                </span>
              </div>
              <input
                id="admin-context-turns"
                type="range"
                min={4}
                max={20}
                value={maxContextTurns}
                onChange={(e) => {
                  setMaxContextTurns(Number(e.target.value));
                  setSavedNotice(null);
                }}
                className="w-full accent-[#0071e3] cursor-pointer"
              />
            </div>

            <div className="space-y-2.5 pt-1">
              <label className="flex items-center justify-between gap-3 text-xs text-[#1d1d1f] cursor-pointer">
                <span>Enable automatic Gemini fallback</span>
                <input
                  type="checkbox"
                  checked={fallbackEnabled}
                  onChange={(e) => {
                    setFallbackEnabled(e.target.checked);
                    setSavedNotice(null);
                  }}
                  className="w-4 h-4 accent-[#0071e3] rounded cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between gap-3 text-xs text-[#1d1d1f] cursor-pointer">
                <span>Require draft confirmation before database writes</span>
                <input
                  type="checkbox"
                  checked={confirmationRequired}
                  onChange={(e) => {
                    setConfirmationRequired(e.target.checked);
                    setSavedNotice(null);
                  }}
                  className="w-4 h-4 accent-[#0071e3] rounded cursor-pointer"
                />
              </label>
            </div>

            {savedNotice && (
              <div className="rounded-xl bg-[#eaf6ef] border border-[#1f7a4c]/20 px-3 py-2 text-xs text-[#1f7a4c] flex items-start gap-2">
                <Check className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                <span>{savedNotice}</span>
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button type="submit" className={ACCENT_BUTTON_CLASS}>
                Save Preview Config
              </button>
              <button
                type="button"
                onClick={() => {
                  setPrimaryModel('openai/gpt-oss-20b');
                  setFallbackEnabled(true);
                  setDefaultVoiceLocale('ml-IN');
                  setConfirmationRequired(true);
                  setMaxContextTurns(10);
                  setSavedNotice(null);
                }}
                className={SECONDARY_BUTTON_CLASS}
              >
                Reset
              </button>
            </div>
          </form>
        </SectionCard>
      </div>

      {/* Provider Overview & Error Statistics */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <SectionCard
          title="Provider Usage Overview"
          subtitle="Sample distribution across inference & speech models"
          padding="none"
          className="lg:col-span-7"
        >
          <div className="divide-y divide-black/[0.06]">
            {PLACEHOLDER_AI_STATS.providers.map((prov) => (
              <div key={prov.name} className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-[#1d1d1f]">{prov.name}</p>
                  <p className="text-xs text-[#6e6e73] mt-0.5">
                    <span className="font-mono text-[#1d1d1f]">{prov.model}</span>
                    <span className="mx-1.5 text-[#86868b]" aria-hidden="true">·</span>
                    <span>{prov.role}</span>
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs font-mono tabular-nums shrink-0">
                  <span className="text-[#0071e3] font-semibold">{prov.sharePct}% share</span>
                  <span className="text-[#6e6e73]">{prov.avgLatencyMs}ms</span>
                  <span className="text-[#1f7a4c]">{prov.errorRatePct}% err</span>
                </div>
              </div>
            ))}
          </div>
        </SectionCard>

        <SectionCard
          title="Error Statistics (Sample)"
          subtitle="Categorized failures and built-in client safeguards"
          padding="none"
          className="lg:col-span-5"
        >
          <div className="divide-y divide-black/[0.06]">
            {PLACEHOLDER_AI_STATS.errors.map((err) => (
              <div key={err.category} className="px-4 sm:px-5 py-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-[#1d1d1f]">{err.category}</p>
                  <p className="text-xs text-[#6e6e73] mt-0.5">{err.mitigation}</p>
                </div>
                <span className="text-xs font-mono tabular-nums font-semibold text-[#1d1d1f] shrink-0">
                  {err.count}
                </span>
              </div>
            ))}
          </div>
        </SectionCard>
      </div>
    </div>
  );
};
