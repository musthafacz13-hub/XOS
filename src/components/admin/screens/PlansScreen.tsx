import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CreditCard, Plus, RefreshCw } from 'lucide-react';
import { SubscriptionPlanItem, UserSubscriptionItem } from '../adminTypes';
import {
  AdminEmptyState,
  AdminErrorState,
  AdminLoadingState,
  AdminStatusLabel,
  AdminTone
} from '../components/AdminPrimitives';

interface PlansScreenProps {
  accessToken: string;
  onDataChanged?: () => void;
}

const SUB_STATUS_TONE: Record<UserSubscriptionItem['status'], AdminTone> = {
  active: 'positive',
  trialing: 'accent',
  past_due: 'warning',
  canceled: 'danger'
};

export const PlansScreen: React.FC<PlansScreenProps> = ({ accessToken, onDataChanged }) => {
  const [plans, setPlans] = useState<SubscriptionPlanItem[]>([]);
  const [subscriptions, setSubscriptions] = useState<UserSubscriptionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [priceMonthly, setPriceMonthly] = useState('0');
  const [priceYearly, setPriceYearly] = useState('0');
  const [aiMonthlyLimit, setAiMonthlyLimit] = useState('150');
  const [description, setDescription] = useState('');

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadPlans = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/plans', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        }
      });
      const payload = (await res.json().catch(() => ({}))) as {
        plans?: SubscriptionPlanItem[];
        subscriptions?: UserSubscriptionItem[];
        error?: string;
      };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setError(payload.error || 'Failed to load subscription data from Supabase.');
        return;
      }
      setPlans(Array.isArray(payload.plans) ? payload.plans : []);
      setSubscriptions(Array.isArray(payload.subscriptions) ? payload.subscriptions : []);
    } catch {
      if (mountedRef.current) {
        setError('Network error while connecting to /api/admin/plans.');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [accessToken]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/plans', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          kind: 'plan',
          code,
          name,
          description,
          priceMonthly: Number(priceMonthly),
          priceYearly: Number(priceYearly),
          aiMonthlyLimit: Number(aiMonthlyLimit),
          currency: 'INR',
          isActive: true
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to save subscription plan.');
        return;
      }
      setCode('');
      setName('');
      setDescription('');
      await loadPlans();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while saving subscription plan.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleTogglePlanActive = async (plan: SubscriptionPlanItem) => {
    if (!accessToken || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/plans', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          kind: 'plan',
          id: plan.id,
          isActive: !plan.is_active
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to update plan status.');
        return;
      }
      await loadPlans();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while updating subscription plan.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleUpdateSubscriptionStatus = async (
    sub: UserSubscriptionItem,
    nextStatus: UserSubscriptionItem['status']
  ) => {
    if (!accessToken || submitting) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/plans', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          kind: 'subscription',
          id: sub.id,
          status: nextStatus
        })
      });
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(payload.error || 'Failed to update user subscription.');
        return;
      }
      await loadPlans();
      onDataChanged?.();
    } catch {
      if (mountedRef.current) {
        setActionError('Network error while updating subscription.');
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Create / Upsert Plan */}
      <section className="rounded-2xl border border-black/[0.08] bg-white p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#1d1d1f]">
              Create or Update Subscription Plan
            </h2>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Backed by <span className="font-mono">public.subscription_plans</span> and{' '}
              <span className="font-mono">public.user_subscriptions</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadPlans()}
            disabled={loading}
            className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <form onSubmit={(e) => void handleSavePlan(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <input
            type="text"
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Code (e.g. pro)"
            className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f] font-mono"
          />
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Plan name"
            className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <input
            type="number"
            min="0"
            step="1"
            value={priceMonthly}
            onChange={(e) => setPriceMonthly(e.target.value)}
            placeholder="Monthly price"
            aria-label="Monthly price"
            className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <input
            type="number"
            min="0"
            step="1"
            value={priceYearly}
            onChange={(e) => setPriceYearly(e.target.value)}
            placeholder="Yearly price"
            aria-label="Yearly price"
            className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <input
            type="number"
            min="0"
            step="1"
            value={aiMonthlyLimit}
            onChange={(e) => setAiMonthlyLimit(e.target.value)}
            placeholder="AI monthly quota"
            aria-label="AI monthly limit"
            className="min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short description..."
            className="sm:col-span-2 lg:col-span-4 min-h-[40px] px-3 rounded-xl border border-black/[0.08] bg-[#fbfbfd] text-xs text-[#1d1d1f]"
          />
          <button
            type="submit"
            disabled={submitting || !code.trim() || !name.trim()}
            className="min-h-[40px] px-4 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{submitting ? 'Saving...' : 'Save Plan'}</span>
          </button>
        </form>

        {actionError && (
          <div className="rounded-xl border border-[#c92a2a]/20 bg-[#fef2f2] px-3.5 py-2.5 text-xs text-[#c92a2a]">
            {actionError}
          </div>
        )}
      </section>

      {loading && plans.length === 0 ? (
        <AdminLoadingState label="Loading live plans and subscriptions from Supabase..." />
      ) : error ? (
        <AdminErrorState message={error} onRetry={() => void loadPlans()} />
      ) : (
        <>
          {plans.length === 0 ? (
            <AdminEmptyState
              icon={<CreditCard className="w-5 h-5" />}
              title="No subscription plans configured yet"
              description="Create your first subscription tier above to begin tracking OVELIS entitlements."
            />
          ) : (
            <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {plans.map((plan) => (
                <div
                  key={plan.id}
                  className="rounded-2xl border border-black/[0.08] bg-white p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-[#1d1d1f]">{plan.name}</h3>
                        <span className="text-[11px] font-mono text-[#86868b]">{plan.code}</span>
                      </div>
                      <AdminStatusLabel
                        label={plan.is_active ? 'Active' : 'Archived'}
                        tone={plan.is_active ? 'positive' : 'neutral'}
                      />
                    </div>
                    {plan.description && (
                      <p className="text-xs text-[#6e6e73] leading-relaxed">{plan.description}</p>
                    )}
                    <div className="pt-1 text-xs font-mono text-[#1d1d1f]">
                      {plan.currency} {Number(plan.price_monthly).toLocaleString()}/mo ·{' '}
                      {Number(plan.price_yearly).toLocaleString()}/yr
                    </div>
                    <div className="text-[11px] text-[#6e6e73]">
                      AI quota: <span className="font-mono">{plan.ai_monthly_limit.toLocaleString()}</span> requests/mo
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleTogglePlanActive(plan)}
                    className="min-h-[36px] px-3 rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-xs font-medium text-[#1d1d1f] cursor-pointer disabled:opacity-50"
                  >
                    {plan.is_active ? 'Archive Plan' : 'Reactivate Plan'}
                  </button>
                </div>
              ))}
            </section>
          )}

          {/* User Subscriptions */}
          <section className="rounded-2xl border border-black/[0.08] bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-black/[0.06] flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-semibold text-[#1d1d1f]">User Subscriptions</h3>
                <p className="text-xs text-[#6e6e73] mt-0.5">
                  Live rows from <span className="font-mono">public.user_subscriptions</span>.
                </p>
              </div>
              <span className="text-xs font-mono text-[#6e6e73]">
                {subscriptions.length} {subscriptions.length === 1 ? 'record' : 'records'}
              </span>
            </div>
            {subscriptions.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#6e6e73]">
                No user subscriptions assigned yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-black/[0.06] bg-[#fbfbfd] text-[11px] font-semibold text-[#6e6e73] uppercase tracking-[0.04em]">
                      <th className="py-3 px-4">User</th>
                      <th className="py-3 px-3">Plan ID</th>
                      <th className="py-3 px-3">Cycle</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-4 text-right">Update</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.06] text-xs">
                    {subscriptions.map((sub) => (
                      <tr key={sub.id} className="hover:bg-[#fbfbfd]">
                        <td className="py-3 px-4 text-[#1d1d1f]">
                          {sub.user_email || sub.user_id}
                        </td>
                        <td className="py-3 px-3 font-mono text-[11px] text-[#6e6e73]">
                          {plans.find((p) => p.id === sub.plan_id)?.name || sub.plan_id}
                        </td>
                        <td className="py-3 px-3 capitalize text-[#6e6e73]">{sub.billing_cycle}</td>
                        <td className="py-3 px-3">
                          <AdminStatusLabel
                            label={sub.status.replace('_', ' ')}
                            tone={SUB_STATUS_TONE[sub.status] || 'neutral'}
                          />
                        </td>
                        <td className="py-3 px-4 text-right">
                          <select
                            aria-label={`Subscription status for ${sub.user_email || sub.user_id}`}
                            value={sub.status}
                            disabled={submitting}
                            onChange={(e) =>
                              void handleUpdateSubscriptionStatus(
                                sub,
                                e.target.value as UserSubscriptionItem['status']
                              )
                            }
                            className="min-h-[32px] px-2.5 rounded-lg border border-black/[0.08] bg-white text-xs text-[#1d1d1f]"
                          >
                            <option value="active">Active</option>
                            <option value="trialing">Trialing</option>
                            <option value="past_due">Past Due</option>
                            <option value="canceled">Canceled</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
