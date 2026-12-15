import React from 'react';
import { CalendarClock, CheckCircle2, Settings2 } from 'lucide-react';
import { SECONDARY_BUTTON_CLASS, SectionCard, SUBTLE_BUTTON_CLASS } from '../ui';
import { formatCurrency } from '../../utils/formatters';
import type { CurrencyCode } from '../../types';
import type { MonthlySuggestionCycleItem } from '../../types/monthlySuggestions';

interface MonthlySuggestionsDashboardCardProps {
  monthLabel: string;
  currency: CurrencyCode;
  cycleItems: MonthlySuggestionCycleItem[];
  totalSavedCount: number;
  loading: boolean;
  notice?: string | null;
  onOpenPopup: () => void;
  onOpenManager: () => void;
}

export const MonthlySuggestionsDashboardCard: React.FC<MonthlySuggestionsDashboardCardProps> = ({
  monthLabel,
  currency,
  cycleItems,
  totalSavedCount,
  loading,
  notice,
  onOpenPopup,
  onOpenManager
}) => {
  const pendingItems = cycleItems.filter(i => !i.isAddedForMonth);
  const addedItems = cycleItems.filter(i => i.isAddedForMonth);
  const pendingTotal = pendingItems.reduce((sum, i) => sum + i.suggestion.suggestedAmount, 0);

  const summaryText = loading && totalSavedCount === 0
    ? 'Loading your monthly checklist…'
    : totalSavedCount === 0
      ? 'Set up recurring bills like rent, electricity, internet, or custom expenses to review each month.'
      : cycleItems.length === 0
        ? `All ${totalSavedCount} saved suggestions are currently paused.`
        : pendingItems.length === 0
          ? `All ${addedItems.length} regular expenses for ${monthLabel} have been added.`
          : `${pendingItems.length} pending (${formatCurrency(pendingTotal, currency)}) · ${addedItems.length} added for ${monthLabel}`;

  return (
    <SectionCard
      title={`Monthly Expense Plan · ${monthLabel}`}
      subtitle="Nothing is counted as spending until you review and confirm."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenManager}
            className={SECONDARY_BUTTON_CLASS}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Manage</span>
          </button>
          <button
            type="button"
            onClick={onOpenPopup}
            className={SUBTLE_BUTTON_CLASS}
          >
            <CalendarClock className="w-3.5 h-3.5 text-[#0071e3]" />
            <span>{pendingItems.length > 0 ? `Review (${pendingItems.length})` : 'View plan'}</span>
          </button>
        </div>
      }
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#6e6e73]">
        <div className="flex items-center gap-2 min-w-0">
          {pendingItems.length === 0 && cycleItems.length > 0 && (
            <CheckCircle2 className="w-4 h-4 text-[#1f7a4c] shrink-0" />
          )}
          <span className="font-mono tabular-nums sm:font-sans">{summaryText}</span>
        </div>

        {notice && (
          <span className="text-xs font-medium text-[#1f7a4c] shrink-0">
            {notice}
          </span>
        )}
      </div>
    </SectionCard>
  );
};
