import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  ListChecks,
  Plus,
  Settings2,
  WifiOff
} from 'lucide-react';
import { Modal, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SELECT_CLASS, SUBTLE_BUTTON_CLASS } from '../ui';
import { formatCurrency } from '../../utils/formatters';
import { formatShortDueDateLabel } from '../../utils/monthlySuggestions';
import { sanitizeDatabaseErrorMessage } from '../../utils/authValidation';
import type { CurrencyCode, PaymentMethod } from '../../types';
import type {
  ConfirmMonthlySuggestionsResult,
  MonthlyExpenseSuggestion,
  MonthlySuggestionCycleItem
} from '../../types/monthlySuggestions';

interface MonthlySuggestionsPopupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onMaybeLater: () => Promise<void> | void;
  onOpenManager: () => void;
  monthLabel: string;
  targetMonth: string;
  currency: CurrencyCode;
  cycleItems: MonthlySuggestionCycleItem[];
  loading: boolean;
  error: string | null;
  isOffline: boolean;
  hasAnySuggestions: boolean;
  onRetry?: () => void;
  onInitializeDefaults: () => Promise<MonthlyExpenseSuggestion[]>;
  onConfirmSelected: (input: {
    suggestionIds: string[];
    targetMonth: string;
    paymentMethod: PaymentMethod;
    amountOverrides?: Record<string, number>;
  }) => Promise<ConfirmMonthlySuggestionsResult>;
  onCompletedNotice?: (message: string) => void;
}

const PAYMENT_METHODS: PaymentMethod[] = [
  'Cash',
  'Credit Card',
  'Debit Card',
  'Bank Transfer',
  'Digital Wallet'
];

export const MonthlySuggestionsPopupModal: React.FC<MonthlySuggestionsPopupModalProps> = ({
  isOpen,
  onClose,
  onMaybeLater,
  onOpenManager,
  monthLabel,
  targetMonth,
  currency,
  cycleItems,
  loading,
  error,
  isOffline,
  hasAnySuggestions,
  onRetry,
  onInitializeDefaults,
  onConfirmSelected,
  onCompletedNotice
}) => {
  const paymentSelectId = useId();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [amountDrafts, setAmountDrafts] = useState<Record<string, string>>({});
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Bank Transfer');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ConfirmMonthlySuggestionsResult | null>(null);
  const isSubmittingRef = useRef(false);

  const pendingItems = useMemo(
    () => cycleItems.filter(item => !item.isAddedForMonth),
    [cycleItems]
  );

  const addedItems = useMemo(
    () => cycleItems.filter(item => item.isAddedForMonth),
    [cycleItems]
  );

  // Sync defaults cleanly whenever modal opens or cycleItems update
  useEffect(() => {
    if (!isOpen) return;
    setSubmitError(null);
    setLastResult(null);

    const pendingIdSet = new Set(pendingItems.map(i => i.suggestion.id));
    setSelectedIds(prev => {
      if (prev.length === 0) {
        return pendingItems.map(i => i.suggestion.id);
      }
      const preserved = prev.filter(id => pendingIdSet.has(id));
      return preserved.length > 0 ? preserved : pendingItems.map(i => i.suggestion.id);
    });

    setAmountDrafts(prev => {
      const next: Record<string, string> = {};
      for (const item of pendingItems) {
        next[item.suggestion.id] =
          prev[item.suggestion.id] !== undefined
            ? prev[item.suggestion.id]
            : String(item.suggestion.suggestedAmount);
      }
      return next;
    });
  }, [isOpen, targetMonth, pendingItems]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const { selectedTotal, hasInvalidSelectedAmount } = useMemo(() => {
    let total = 0;
    let invalid = false;
    for (const item of pendingItems) {
      if (!selectedSet.has(item.suggestion.id)) continue;
      const raw = amountDrafts[item.suggestion.id] ?? String(item.suggestion.suggestedAmount);
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 9999999999.99) {
        invalid = true;
      } else {
        total += Number(parsed.toFixed(2));
      }
    }
    return {
      selectedTotal: Number(total.toFixed(2)),
      hasInvalidSelectedAmount: invalid
    };
  }, [pendingItems, selectedSet, amountDrafts]);

  const toggleItem = (id: string) => {
    if (isOffline || isSubmitting) return;
    setSubmitError(null);
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const handleToggleAll = () => {
    if (isOffline || isSubmitting) return;
    setSubmitError(null);
    if (selectedIds.length === pendingItems.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(pendingItems.map(i => i.suggestion.id));
    }
  };

  const handleInitializeDefaults = async () => {
    if (isOffline || isInitializing || isSubmitting) return;
    setSubmitError(null);
    setIsInitializing(true);
    try {
      await onInitializeDefaults();
    } catch (err) {
      setSubmitError(
        sanitizeDatabaseErrorMessage(err, 'Could not add starter monthly expenses.')
      );
    } finally {
      setIsInitializing(false);
    }
  };

  const handleMaybeLater = async () => {
    if (isSubmitting || isDismissing) return;
    setSubmitError(null);
    if (isOffline) {
      onClose();
      return;
    }
    setIsDismissing(true);
    try {
      await onMaybeLater();
    } catch {
      onClose();
    } finally {
      setIsDismissing(false);
    }
  };

  const handleConfirm = async () => {
    if (isSubmittingRef.current || isSubmitting || isOffline) return;
    if (selectedIds.length === 0) {
      setSubmitError('Select at least one expense to add.');
      return;
    }
    if (hasInvalidSelectedAmount) {
      setSubmitError('Each selected expense must have a valid amount greater than zero.');
      return;
    }

    const amountOverrides: Record<string, number> = {};
    for (const item of pendingItems) {
      if (!selectedSet.has(item.suggestion.id)) continue;
      const raw = amountDrafts[item.suggestion.id];
      const parsed = Number(raw);
      if (
        raw !== undefined &&
        Number.isFinite(parsed) &&
        Math.abs(parsed - item.suggestion.suggestedAmount) >= 0.005
      ) {
        amountOverrides[item.suggestion.id] = Number(parsed.toFixed(2));
      }
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    setLastResult(null);

    try {
      const result = await onConfirmSelected({
        suggestionIds: selectedIds,
        targetMonth,
        paymentMethod,
        ...(Object.keys(amountOverrides).length > 0 ? { amountOverrides } : {})
      });
      setLastResult(result);

      if (result.failed.length === 0) {
        const addedCount = result.added.length;
        const alreadyCount = result.alreadyAdded.length;
        if (addedCount > 0 && onCompletedNotice) {
          onCompletedNotice(
            `Added ${addedCount} ${addedCount === 1 ? 'expense' : 'expenses'} to ${monthLabel}.`
          );
        } else if (alreadyCount > 0 && onCompletedNotice) {
          onCompletedNotice(
            `${alreadyCount} selected ${alreadyCount === 1 ? 'expense was' : 'expenses were'} already added for ${monthLabel}.`
          );
        }
        onClose();
      } else {
        setSubmitError(
          `Added ${result.added.length}, failed ${result.failed.length}. Review the errors below and retry the remaining items.`
        );
      }
    } catch (err) {
      setSubmitError(
        sanitizeDatabaseErrorMessage(err, 'Could not add the selected monthly expenses.')
      );
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const showEmptyOnboarding = !loading && !hasAnySuggestions && cycleItems.length === 0;
  const showAllPaused = !loading && hasAnySuggestions && cycleItems.length === 0;
  const showAllCompleted = !loading && cycleItems.length > 0 && pendingItems.length === 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      disableClose={isSubmitting || isDismissing || isInitializing}
      maxWidth="xl"
      title="Your monthly expenses"
      subtitle="Review your regular expenses and add them to this month’s plan."
      headerExtra={
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0071e3] mb-1">
          <Calendar className="w-3.5 h-3.5 shrink-0" />
          <span>{monthLabel}</span>
        </div>
      }
      footer={
        <div className="w-full flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2">
          <button
            type="button"
            disabled={isSubmitting || isDismissing || isInitializing}
            onClick={() => void handleMaybeLater()}
            className="min-h-[44px] sm:min-h-[40px] px-3 py-2 text-[13px] font-medium text-[#6e6e73] hover:text-[#1d1d1f] rounded-xl transition-colors cursor-pointer disabled:opacity-50"
          >
            {isDismissing ? 'Saving…' : 'Maybe later'}
          </button>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting || isDismissing || isInitializing}
              onClick={onOpenManager}
              className={SECONDARY_BUTTON_CLASS}
            >
              <Settings2 className="w-4 h-4" />
              <span>Manage suggestions</span>
            </button>

            {pendingItems.length > 0 && (
              <button
                type="button"
                disabled={
                  isOffline ||
                  isSubmitting ||
                  isDismissing ||
                  isInitializing ||
                  selectedIds.length === 0 ||
                  hasInvalidSelectedAmount
                }
                title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                onClick={() => void handleConfirm()}
                className={PRIMARY_BUTTON_CLASS}
              >
                <Check className="w-4 h-4" />
                <span>
                  {isSubmitting
                    ? 'Adding expenses…'
                    : `Add selected expenses${selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}`}
                </span>
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {isOffline && (
          <div className="p-3 text-xs bg-[#f5f5f7] border border-black/[0.08] text-[#6e6e73] rounded-xl flex items-center gap-2">
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>You are currently offline. You can view your monthly plan only.</span>
          </div>
        )}

        {error && (
          <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
            {onRetry && !isOffline && (
              <button
                type="button"
                onClick={onRetry}
                className="text-xs font-semibold text-[#991b1b] hover:underline shrink-0 cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {submitError && (
          <div className="p-3 text-xs bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] rounded-xl space-y-1.5">
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{submitError}</span>
            </div>
            {lastResult && lastResult.failed.length > 0 && (
              <ul className="pl-6 list-disc space-y-0.5 text-[11px]">
                {lastResult.failed.map(item => (
                  <li key={item.suggestionId}>
                    {item.title}: {item.error || 'Could not add expense.'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {loading && cycleItems.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#6e6e73]">
            Loading your monthly expense plan…
          </div>
        ) : showEmptyOnboarding ? (
          <div className="py-6 px-4 rounded-2xl bg-[#fbfbfd] border border-black/[0.06] text-center space-y-3">
            <div className="w-10 h-10 rounded-xl bg-[#e8f2ff] text-[#0071e3] flex items-center justify-center mx-auto">
              <ListChecks className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h4 className="text-sm font-semibold text-[#1d1d1f]">
                No monthly suggestions configured yet
              </h4>
              <p className="text-xs text-[#6e6e73] leading-relaxed">
                Start with common monthly bills like rent, electricity, internet, or create your own custom list. Nothing is added to your expenses until you confirm.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                disabled={isOffline || isInitializing}
                onClick={() => void handleInitializeDefaults()}
                className={PRIMARY_BUTTON_CLASS}
              >
                <Plus className="w-4 h-4" />
                <span>{isInitializing ? 'Adding starter list…' : 'Add 10 starter suggestions'}</span>
              </button>
              <button
                type="button"
                onClick={onOpenManager}
                className={SUBTLE_BUTTON_CLASS}
              >
                Create custom
              </button>
            </div>
          </div>
        ) : showAllPaused ? (
          <div className="py-8 px-4 rounded-2xl bg-[#fbfbfd] border border-black/[0.06] text-center space-y-2.5">
            <h4 className="text-sm font-semibold text-[#1d1d1f]">
              All monthly suggestions are paused
            </h4>
            <p className="text-xs text-[#6e6e73] max-w-md mx-auto">
              You can re-enable any paused suggestion or add new ones anytime in Manage suggestions.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {showAllCompleted && (
              <div className="p-3.5 rounded-xl bg-[#f0fdf4] border border-[#1f7a4c]/20 text-[#1f7a4c] text-xs font-medium flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  All active suggested expenses for {monthLabel} have already been added.
                </span>
              </div>
            )}

            {pendingItems.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#6e6e73]">
                    Ready to add for {monthLabel} ({pendingItems.length})
                  </span>
                  <button
                    type="button"
                    disabled={isOffline || isSubmitting}
                    onClick={handleToggleAll}
                    className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {selectedIds.length === pendingItems.length ? 'Clear selection' : 'Select all'}
                  </button>
                </div>

                <div className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden">
                  {pendingItems.map(item => {
                    const { suggestion } = item;
                    const checked = selectedSet.has(suggestion.id);
                    const draftValue = amountDrafts[suggestion.id] ?? String(suggestion.suggestedAmount);
                    const dueLabel = formatShortDueDateLabel(targetMonth, suggestion.dueDay);

                    return (
                      <div
                        key={suggestion.id}
                        className={`px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors ${
                          checked ? 'bg-white' : 'bg-[#fbfbfd]/70 opacity-80'
                        }`}
                      >
                        <label className="flex items-start gap-3 min-w-0 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isOffline || isSubmitting}
                            onChange={() => toggleItem(suggestion.id)}
                            className="mt-0.5 w-4 h-4 rounded border-black/25 text-[#0071e3] focus:ring-[#0071e3] shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <span className="text-sm font-medium text-[#1d1d1f] block truncate">
                              {suggestion.title}
                            </span>
                            <span className="text-xs text-[#6e6e73] block truncate mt-0.5">
                              {suggestion.category} · Due {dueLabel}
                              {suggestion.description ? ` · ${suggestion.description}` : ''}
                            </span>
                          </div>
                        </label>

                        <div className="flex items-center justify-end gap-2 pl-7 sm:pl-0 shrink-0">
                          <span className="text-[11px] font-medium text-[#86868b]">{currency}</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            aria-label={`Amount for ${suggestion.title}`}
                            disabled={isOffline || isSubmitting || !checked}
                            value={draftValue}
                            onChange={(e) =>
                              setAmountDrafts(prev => ({
                                ...prev,
                                [suggestion.id]: e.target.value
                              }))
                            }
                            className="w-28 min-h-[38px] px-2.5 py-1.5 text-right text-sm font-mono tabular-nums text-[#1d1d1f] bg-[#fbfbfd] border border-black/[0.12] rounded-lg focus:outline-none focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 disabled:opacity-60"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Confirmation Payment Method + Live Summary */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 items-end">
                  <div>
                    <label
                      htmlFor={paymentSelectId}
                      className="block text-xs font-medium text-[#6e6e73] mb-1.5"
                    >
                      Payment method for added expenses
                    </label>
                    <select
                      id={paymentSelectId}
                      value={paymentMethod}
                      disabled={isOffline || isSubmitting}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                      className={SELECT_CLASS}
                    >
                      {PAYMENT_METHODS.map(method => (
                        <option key={method} value={method}>
                          {method}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="rounded-xl bg-[#f5f5f7] px-4 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-xs text-[#6e6e73]">
                      Selected ({selectedIds.length})
                    </span>
                    <span className="text-base font-semibold font-mono tabular-nums text-[#1d1d1f]">
                      {hasInvalidSelectedAmount ? '—' : formatCurrency(selectedTotal, currency)}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {addedItems.length > 0 && (
              <div className="space-y-2 pt-1">
                <span className="text-xs font-medium text-[#6e6e73] block">
                  Already added for {monthLabel} ({addedItems.length})
                </span>
                <div className="rounded-2xl border border-black/[0.06] bg-[#fbfbfd] divide-y divide-black/[0.06] overflow-hidden">
                  {addedItems.map(item => (
                    <div
                      key={item.suggestion.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3 opacity-85"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <CheckCircle2 className="w-4 h-4 text-[#1f7a4c] shrink-0" />
                        <div className="min-w-0">
                          <span className="text-[13px] font-medium text-[#1d1d1f] block truncate">
                            {item.suggestion.title}
                          </span>
                          <span className="text-[11px] text-[#6e6e73] block truncate">
                            {item.suggestion.category} · Due {formatShortDueDateLabel(targetMonth, item.suggestion.dueDay)} · Added
                          </span>
                        </div>
                      </div>
                      <span className="text-[13px] font-mono font-medium tabular-nums text-[#6e6e73] shrink-0">
                        {formatCurrency(
                          item.log?.expenseAmount ?? item.suggestion.suggestedAmount,
                          currency
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
