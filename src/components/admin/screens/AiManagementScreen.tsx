import React from 'react';
import { Cpu, Globe, MessageSquare, Users } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AdminDashboardPayload } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel,
  AdminUnavailableNotice
} from '../components/AdminPrimitives';

interface AiManagementScreenProps {
  data: AdminDashboardPayload | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export const AiManagementScreen: React.FC<AiManagementScreenProps> = ({
  data,
  loading,
  error,
  onRetry
}) => {
  if (loading && !data) {
    return <AdminLoadingState label="Loading live OVELIS AI usage from Supabase..." />;
  }

  if (error && !data) {
    return <AdminErrorState message={error} onRetry={onRetry} />;
  }

  if (!data) {
    return (
      <AdminEmptyState
        icon={<Cpu className="w-5 h-5" />}
        title="No OVELIS AI data available"
        description="Unable to load live AI conversation and message counts."
        actionLabel="Retry"
        onAction={onRetry}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Total AI Messages</span>
            <MessageSquare className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#1d1d1f]">
            {data.activity.aiMessagesCount.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            {data.activity.aiMessagesLast30dCount.toLocaleString()} in last 30 days
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>AI Conversations</span>
            <Cpu className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#1d1d1f]">
            {data.activity.aiConversationsCount.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            Stored in public.ai_conversations
          </p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>AI Active Users</span>
            <Users className="w-4 h-4 text-[#1f7a4c]" aria-hidden="true" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#1d1d1f]">
            {data.activity.aiActiveUsersCount.toLocaleString()}
          </div>
          <p className="text-[11px] text-[#6e6e73]">Distinct users with AI threads</p>
        </div>

        <div className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-[#6e6e73]">
            <span>Server AI Gateway</span>
            <Globe className="w-4 h-4 text-[#0071e3]" aria-hidden="true" />
          </div>
          <div className="pt-1">
            <AdminStatusLabel
              label={
                data.aiStatus.aiConfigured
                  ? `Primary: ${data.aiStatus.primaryProvider.toUpperCase()}`
                  : 'Unconfigured'
              }
              tone={data.aiStatus.aiConfigured ? 'positive' : 'warning'}
            />
          </div>
          <p className="text-[11px] text-[#6e6e73]">
            Fallback Gemini: {data.aiStatus.fallbackConfigured ? 'Configured' : 'Not configured'}
          </p>
        </div>
      </div>

      {/* Daily AI Messages Chart */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
        <div>
          <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
            OVELIS AI Message Volume ({data.windowDays}d)
          </h2>
          <p className="text-xs text-[#6e6e73]">
            Real daily message counts recorded in public.ai_messages.
          </p>
        </div>
        {data.dailySeries.every((p) => p.aiMessages === 0) ? (
          <div className="py-10 text-center text-xs text-[#6e6e73] bg-[#fbfbfd] rounded-xl border border-black/[0.05]">
            No OVELIS AI messages recorded during the selected {data.windowDays}-day period.
          </div>
        ) : (
          <div className="h-[240px] w-full">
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
                <Bar dataKey="aiMessages" name="AI Messages" fill="#0071e3" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Language Breakdown + Telemetry Availability */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
          <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
            Conversation Language Preferences
          </h3>
          {data.activity.aiLanguageBreakdown.length === 0 ? (
            <p className="text-xs text-[#6e6e73]">No AI conversations created yet.</p>
          ) : (
            <div className="divide-y divide-black/[0.06] text-xs">
              {data.activity.aiLanguageBreakdown.map((item) => (
                <div key={item.language} className="py-2.5 flex items-center justify-between">
                  <span className="uppercase font-mono text-[#1d1d1f]">{item.language}</span>
                  <span className="font-mono tabular-nums text-[#6e6e73]">
                    {item.count.toLocaleString()} conversations
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-3">
          <h3 className="text-[15px] font-semibold text-[#1d1d1f]">
            Provider Latency &amp; Error Telemetry
          </h3>
          <AdminUnavailableNotice
            title="Per-request latency & error telemetry table not configured"
            description="The current Supabase schema stores ai_conversations and ai_messages without a dedicated gateway latency or error-rate telemetry table. Real server provider readiness is shown above without fabricated millisecond metrics."
          />
        </section>
      </div>
    </div>
  );
};
