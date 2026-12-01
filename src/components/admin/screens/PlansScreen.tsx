import React, { useState } from 'react';
import { Check, CreditCard, PencilLine } from 'lucide-react';
import {
  ACCENT_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MetricCard,
  SECONDARY_BUTTON_CLASS,
  SectionCard,
  SegmentedControl
} from '../../ui';
import {
  AdminPlanSpec,
  PLACEHOLDER_PLANS,
  PLACEHOLDER_USERS,
  PreviewDataMode
} from '../adminTypes';
import {
  AdminEmptyState,
  AdminPlaceholderNotice,
  AdminStatusLabel
} from '../components/AdminPrimitives';

interface PlansScreenProps {
  dataMode: PreviewDataMode;
  onChangeDataMode: (mode: PreviewDataMode) => void;
}

const BILLING_CYCLE_OPTIONS = [
  { id: 'monthly' as const, label: 'Monthly Pricing' },
  { id: 'annual' as const, label: 'Annual Pricing' }
];

const COMPARISON_ROWS: Array<{
  feature: string;
  freeValue: string;
  proValue: string;
}> = [
  {
    feature: 'Expenses, Income & Debt Records',
    freeValue: 'Unlimited',
    proValue: 'Unlimited'
  },
  {
    feature: 'Attendance & Daily Salary Ledger',
    freeValue: 'Present · Absent · Holiday',
    proValue: 'Full Ledger + Add-On History'
  },
  {
    feature: 'OVELIS AI Monthly Quota',
    freeValue: '50 requests / mo',
    proValue: '1,000 requests / mo'
  },
  {
    feature: 'Bilingual Voice STT & TTS',
    freeValue: 'Standard queue',
    proValue: 'Priority routing'
  },
  {
    feature: 'PDF & JSON Exports',
    freeValue: 'Manual local export',
    proValue: 'Branded PDF + Scheduled Backup'
  },
  {
    feature: 'Support Triage Target',
    freeValue: 'Standard queue',
    proValue: '12-hour priority target'
  }
];

export const PlansScreen: React.FC<PlansScreenProps> = ({
  dataMode,
  onChangeDataMode
}) => {
  const [plans, setPlans] = useState<AdminPlanSpec[]>(PLACEHOLDER_PLANS);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [editingPlanId, setEditingPlanId] = useState<'free' | 'pro' | null>(null);
  const [draftAiLimit, setDraftAiLimit] = useState('');
  const [draftMonthlyPrice, setDraftMonthlyPrice] = useState('');
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const openPlanEditor = (plan: AdminPlanSpec) => {
    setEditingPlanId(plan.id);
    setDraftAiLimit(plan.limits.aiRequestsPerMonth);
    setDraftMonthlyPrice(plan.monthlyPriceLabel);
    setSavedNotice(null);
  };

  const handleSavePlanEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlanId) return;
    setPlans((prev) =>
      prev.map((p) =>
        p.id === editingPlanId
          ? {
              ...p,
              monthlyPriceLabel: draftMonthlyPrice.trim() || p.monthlyPriceLabel,
              limits: {
                ...p.limits,
                aiRequestsPerMonth: draftAiLimit.trim() || p.limits.aiRequestsPerMonth
              }
            }
          : p
      )
    );
    setSavedNotice(`Updated ${editingPlanId.toUpperCase()} plan limits in UI preview state.`);
    setEditingPlanId(null);
  };

  if (dataMode === 'empty') {
    return (
      <div className="space-y-5">
        <AdminPlaceholderNotice
          sectionLabel="Plans & Subscriptions"
          isEmpty
          onShowEmpty={() => onChangeDataMode('empty')}
          onShowSample={() => onChangeDataMode('sample')}
        />
        <AdminEmptyState
          icon={<CreditCard className="w-5 h-5" />}
          title="No billing provider connected"
          description="Subscription status, invoice records, and tier entitlements remain unlinked in Phase 1 frontend preview."
          actionLabel="Load sample plans UI"
          onAction={() => onChangeDataMode('sample')}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <AdminPlaceholderNotice
        sectionLabel="Plans & Subscriptions"
        isEmpty={false}
        onShowEmpty={() => onChangeDataMode('empty')}
        onShowSample={() => onChangeDataMode('sample')}
      />

      {/* Subscription Overview Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <MetricCard label="Free Workspaces (Sample)" value="612" sublabel="Placeholder distribution · 78.5%" />
        <MetricCard label="Pro Subscriptions (Sample)" value="168" tone="accent" sublabel="Placeholder paid & trial · 21.5%" />
        <MetricCard label="Monthly Recurring Preview" value="₹33,432" sublabel="Illustrative UI figure only" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[#1d1d1f]">Plan Tiers &amp; Limits</h2>
        <SegmentedControl
          options={BILLING_CYCLE_OPTIONS}
          value={billingCycle}
          onChange={setBillingCycle}
          ariaLabel="Billing display cycle"
        />
      </div>

      {savedNotice && (
        <div className="rounded-xl border border-[#1f7a4c]/20 bg-[#eaf6ef] px-3.5 py-2.5 flex items-center gap-2 text-xs text-[#1f7a4c] font-medium">
          <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{savedNotice}</span>
        </div>
      )}

      {/* Free vs Pro Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {plans.map((plan) => (
          <SectionCard
            key={plan.id}
            surface={plan.id === 'pro' ? 'grouped' : 'white'}
            className="flex flex-col justify-between gap-5"
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-[#0071e3]">{plan.audienceLabel}</p>
                  <h3 className="text-lg font-semibold text-[#1d1d1f] mt-0.5">{plan.name}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => openPlanEditor(plan)}
                  className="min-h-[36px] px-3 py-1.5 rounded-xl border border-black/[0.1] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <PencilLine className="w-3.5 h-3.5" />
                  <span>Manage Plan</span>
                </button>
              </div>

              <div className="flex items-baseline justify-between gap-2 pb-3 border-b border-black/[0.06]">
                <span className="text-2xl font-semibold font-mono tabular-nums text-[#1d1d1f]">
                  {billingCycle === 'monthly' ? plan.monthlyPriceLabel : plan.annualPriceLabel}
                </span>
                <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
                  {plan.activeWorkspacesPlaceholder}
                </span>
              </div>

              <p className="text-xs text-[#6e6e73] leading-relaxed">{plan.description}</p>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 text-xs">
                <div className="rounded-xl bg-[#f5f5f7] px-3 py-2">
                  <dt className="text-[#86868b]">OVELIS AI Quota</dt>
                  <dd className="font-medium text-[#1d1d1f] mt-0.5">{plan.limits.aiRequestsPerMonth}</dd>
                </div>
                <div className="rounded-xl bg-[#f5f5f7] px-3 py-2">
                  <dt className="text-[#86868b]">Exports &amp; Reports</dt>
                  <dd className="font-medium text-[#1d1d1f] mt-0.5">{plan.limits.exports}</dd>
                </div>
              </dl>
            </div>

            {editingPlanId === plan.id && (
              <form
                onSubmit={handleSavePlanEdit}
                className="pt-4 border-t border-black/[0.06] space-y-3"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={LABEL_CLASS}>Display Price</label>
                    <input
                      type="text"
                      value={draftMonthlyPrice}
                      onChange={(e) => setDraftMonthlyPrice(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLASS}>AI Quota Limit</label>
                    <input
                      type="text"
                      value={draftAiLimit}
                      onChange={(e) => setDraftAiLimit(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button type="submit" className={ACCENT_BUTTON_CLASS}>
                    Apply Preview Update
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingPlanId(null)}
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </SectionCard>
        ))}
      </div>

      {/* Plan Comparison Matrix */}
      <SectionCard
        title="Plan Comparison Matrix"
        subtitle="Concrete entitlements and operational boundaries per tier"
        padding="none"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06] text-[11px] font-medium text-[#86868b] bg-[#fbfbfd]">
                <th className="py-2.5 px-4">Capability</th>
                <th className="py-2.5 px-4">OVELIS Free</th>
                <th className="py-2.5 px-4 text-[#0071e3]">OVELIS Pro</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.06] text-xs">
              {COMPARISON_ROWS.map((row) => (
                <tr key={row.feature} className="hover:bg-[#fbfbfd]">
                  <td className="py-3 px-4 font-medium text-[#1d1d1f]">{row.feature}</td>
                  <td className="py-3 px-4 text-[#6e6e73]">{row.freeValue}</td>
                  <td className="py-3 px-4 font-medium text-[#1d1d1f]">{row.proValue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>

      {/* Sample Workspace Subscriptions List */}
      <SectionCard
        title="Subscription Overview"
        subtitle="Sample tenant tier & status list (placeholder preview rows)"
        padding="none"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-black/[0.06] text-[11px] font-medium text-[#86868b] bg-[#fbfbfd]">
                <th className="py-2.5 px-4">Workspace</th>
                <th className="py-2.5 px-4">Plan</th>
                <th className="py-2.5 px-4">State</th>
                <th className="py-2.5 px-4 text-right">Monthly AI Usage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.06] text-xs">
              {PLACEHOLDER_USERS.slice(0, 5).map((u) => (
                <tr key={u.id} className="hover:bg-[#fbfbfd]">
                  <td className="py-3 px-4">
                    <span className="font-medium text-[#1d1d1f]">{u.name}</span>
                    <span className="block text-[11px] text-[#6e6e73]">{u.email}</span>
                  </td>
                  <td className="py-3 px-4 font-medium text-[#1d1d1f]">{u.plan}</td>
                  <td className="py-3 px-4">
                    <AdminStatusLabel
                      label={u.status === 'Trial' ? 'Trial (Preview)' : u.status}
                      tone={u.status === 'Active' ? 'positive' : u.status === 'Trial' ? 'accent' : 'warning'}
                    />
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#1d1d1f]">
                    {u.monthlyAiRequests}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
};
