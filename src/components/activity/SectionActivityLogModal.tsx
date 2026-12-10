import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { History, Search, X } from 'lucide-react';
import { useXOSData } from '../../hooks/useXOSData';
import {
  ActivityLogSection,
  SECTION_ACTIVITY_META,
  buildSectionActivityLogs,
  formatActivityTimestampLabel
} from '../../utils/activityLogs';
import { Modal, PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS, SELECT_CLASS } from '../ui';

interface SectionActivityLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  section: ActivityLogSection;
}

export const SectionActivityLogModal: React.FC<SectionActivityLogModalProps> = ({
  isOpen,
  onClose,
  section
}) => {
  const data = useXOSData();
  const meta = SECTION_ACTIVITY_META[section];

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [primaryFilter, setPrimaryFilter] = useState('all');
  const [secondaryFilter, setSecondaryFilter] = useState('all');
  const [visibleLimit, setVisibleLimit] = useState(40);

  useEffect(() => {
    if (isOpen) {
      setSearchQuery('');
      setPrimaryFilter('all');
      setSecondaryFilter('all');
      setVisibleLimit(40);
    }
  }, [isOpen, section]);

  useEffect(() => {
    setVisibleLimit(40);
  }, [deferredSearch, primaryFilter, secondaryFilter]);

  const allEntries = useMemo(
    () =>
      buildSectionActivityLogs(section, {
        currency: data.settings.currency,
        expenses: data.expenses,
        incomes: data.incomes,
        debts: data.debts,
        debtRepayments: data.debtRepayments,
        savingsGoals: data.savingsGoals,
        savingsTransactions: data.savingsTransactions,
        goals: data.goals,
        attendance: data.attendance,
        salaryPayouts: data.salaryPayouts
      }),
    [
      section,
      data.settings.currency,
      data.expenses,
      data.incomes,
      data.debts,
      data.debtRepayments,
      data.savingsGoals,
      data.savingsTransactions,
      data.goals,
      data.attendance,
      data.salaryPayouts
    ]
  );

  const primaryOptions = useMemo(() => {
    const set = new Set<string>();
    allEntries.forEach(entry => {
      if (entry.filterKey) set.add(entry.filterKey);
    });
    return Array.from(set);
  }, [allEntries]);

  const secondaryOptions = useMemo(() => {
    if (!meta.secondaryFilterLabel) return [];
    const set = new Set<string>();
    allEntries.forEach(entry => {
      if (entry.secondaryFilterKey) set.add(entry.secondaryFilterKey);
    });
    return Array.from(set);
  }, [allEntries, meta.secondaryFilterLabel]);

  const filteredEntries = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return allEntries.filter(entry => {
      if (primaryFilter !== 'all' && entry.filterKey !== primaryFilter) return false;
      if (secondaryFilter !== 'all' && entry.secondaryFilterKey !== secondaryFilter) return false;
      if (q) {
        const haystack = `${entry.title} ${entry.metaParts.join(' ')} ${entry.details || ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allEntries, primaryFilter, secondaryFilter, deferredSearch]);

  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleLimit),
    [filteredEntries, visibleLimit]
  );

  const hasActiveFilters = Boolean(searchQuery.trim()) || primaryFilter !== 'all' || secondaryFilter !== 'all';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={meta.title}
      subtitle={meta.subtitle}
      maxWidth="2xl"
      footer={
        <div className="w-full flex items-center justify-between gap-3">
          <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
            {filteredEntries.length} {filteredEntries.length === 1 ? 'entry' : 'entries'}
          </span>
          <button type="button" onClick={onClose} className={PRIMARY_BUTTON_CLASS}>
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Section-specific Search & Filters */}
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[#86868b] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${meta.title.toLowerCase()}…`}
              aria-label={`Search ${meta.title}`}
              className="w-full min-h-[42px] sm:min-h-[38px] pl-9 pr-8 py-1.5 text-base sm:text-sm text-[#1d1d1f] bg-[#f5f5f7] border border-transparent rounded-xl placeholder:text-[#86868b] focus:outline-none focus:bg-white focus:border-[#0071e3] focus:ring-2 focus:ring-[#0071e3]/15 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[#86868b] hover:text-[#1d1d1f] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {primaryOptions.length > 0 && (
            <select
              value={primaryFilter}
              onChange={(e) => setPrimaryFilter(e.target.value)}
              aria-label={`Filter by ${meta.primaryFilterLabel}`}
              className={`${SELECT_CLASS} sm:w-44 min-h-[42px] sm:min-h-[38px] py-1.5`}
            >
              <option value="all">All {meta.primaryFilterLabel}s</option>
              {primaryOptions.map(opt => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          )}

          {meta.secondaryFilterLabel && secondaryOptions.length > 0 && (
            <select
              value={secondaryFilter}
              onChange={(e) => setSecondaryFilter(e.target.value)}
              aria-label={`Filter by ${meta.secondaryFilterLabel}`}
              className={`${SELECT_CLASS} sm:w-44 min-h-[42px] sm:min-h-[38px] py-1.5`}
            >
              <option value="all">All {meta.secondaryFilterLabel}s</option>
              {secondaryOptions.map(opt => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Chronological Timeline List */}
        {visibleEntries.length === 0 ? (
          <div className="py-12 px-4 text-center rounded-2xl border border-black/[0.06] bg-[#fbfbfd]">
            <div className="w-10 h-10 rounded-xl bg-[#f5f5f7] text-[#86868b] flex items-center justify-center mx-auto mb-3">
              <History className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-[#1d1d1f]">
              {hasActiveFilters ? 'No matching activity entries' : meta.emptyTitle}
            </p>
            <p className="text-xs text-[#6e6e73] mt-1 max-w-sm mx-auto leading-relaxed">
              {hasActiveFilters
                ? 'Adjust your search or filter selection to inspect earlier records.'
                : meta.emptyDescription}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setPrimaryFilter('all');
                  setSecondaryFilter('all');
                }}
                className={`${SECONDARY_BUTTON_CLASS} mt-4`}
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden">
            {visibleEntries.map(entry => (
              <div
                key={entry.id}
                className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2 sm:gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-[14px] font-medium text-[#1d1d1f] break-words leading-snug">
                    {entry.title}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#6e6e73]">
                    <span className="font-mono tabular-nums text-[#86868b]">
                      {formatActivityTimestampLabel(entry)}
                    </span>
                    {entry.metaParts.map((part, idx) => (
                      <React.Fragment key={`${entry.id}_meta_${idx}`}>
                        <span aria-hidden="true" className="text-[#86868b]">·</span>
                        <span>{part}</span>
                      </React.Fragment>
                    ))}
                  </div>
                  {entry.details && (
                    <p className="text-xs text-[#6e6e73] leading-relaxed pt-0.5 break-words">
                      {entry.details}
                    </p>
                  )}
                </div>

                {entry.amountText && (
                  <div
                    className={`text-[14px] font-mono font-semibold tabular-nums shrink-0 sm:text-right ${
                      entry.amountTone === 'positive'
                        ? 'text-[#1f7a4c]'
                        : entry.amountTone === 'negative'
                          ? 'text-[#1d1d1f]'
                          : 'text-[#6e6e73]'
                    }`}
                  >
                    {entry.amountText}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {filteredEntries.length > visibleEntries.length && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              onClick={() => setVisibleLimit(prev => prev + 40)}
              className={SECONDARY_BUTTON_CLASS}
            >
              Show {Math.min(40, filteredEntries.length - visibleEntries.length)} More Entries
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
};
