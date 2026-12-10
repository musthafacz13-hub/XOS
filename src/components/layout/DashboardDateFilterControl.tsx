import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { DateRangeFilter } from '../../types';
import { formatHumanDate } from '../../utils/formatters';
import {
  DASHBOARD_DATE_FILTER_OPTIONS,
  DashboardDateFilterPreset,
  getDefaultCustomDateRange,
  normalizeDashboardPreset,
  validateCustomDateRange
} from '../../utils/dateRangeFilter';
import { SegmentedControl } from '../ui/SegmentedControl';
import {
  ACCENT_BUTTON_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../ui/FormControls';

interface DashboardDateFilterControlProps {
  dateFilter: DateRangeFilter;
  setDateFilter: React.Dispatch<React.SetStateAction<DateRangeFilter>>;
  isCustomizeOpen: boolean;
  setIsCustomizeOpen: React.Dispatch<React.SetStateAction<boolean>>;
  accountCreatedAtOverride?: string | null;
  popoverAlign?: 'left' | 'right';
}

export const DashboardDateFilterControl: React.FC<DashboardDateFilterControlProps> = ({
  dateFilter,
  setDateFilter,
  isCustomizeOpen,
  setIsCustomizeOpen,
  accountCreatedAtOverride,
  popoverAlign = 'left'
}) => {
  const { user } = useAuth();
  const createdAt = accountCreatedAtOverride !== undefined ? accountCreatedAtOverride : user?.created_at;

  const desktopContainerRef = useRef<HTMLDivElement | null>(null);
  const mobileSheetRef = useRef<HTMLDivElement | null>(null);
  const fromInputDesktopId = useId();
  const toInputDesktopId = useId();
  const fromInputMobileId = useId();
  const toInputMobileId = useId();

  const defaultRange = useMemo(
    () => getDefaultCustomDateRange(createdAt),
    [createdAt, isCustomizeOpen]
  );

  const accountCreationDate = defaultRange.accountCreationDate;
  const today = defaultRange.today;

  const [draftStartDate, setDraftStartDate] = useState<string>('');
  const [draftEndDate, setDraftEndDate] = useState<string>('');
  const [submitAttempted, setSubmitAttempted] = useState<boolean>(false);

  // Sync draft dates whenever Customize opens
  useEffect(() => {
    if (!isCustomizeOpen) {
      setSubmitAttempted(false);
      return;
    }

    const freshDefaults = getDefaultCustomDateRange(createdAt);
    if (!freshDefaults.valid) {
      setDraftStartDate('');
      setDraftEndDate('');
      return;
    }

    if (
      dateFilter.preset === 'custom' &&
      dateFilter.startDate &&
      dateFilter.endDate
    ) {
      const existingValid = validateCustomDateRange({
        startDate: dateFilter.startDate,
        endDate: dateFilter.endDate,
        accountCreationDate: freshDefaults.accountCreationDate,
        today: freshDefaults.today
      });

      if (existingValid.valid) {
        setDraftStartDate(existingValid.startDate);
        setDraftEndDate(existingValid.endDate);
        return;
      }
    }

    setDraftStartDate(freshDefaults.startDate);
    setDraftEndDate(freshDefaults.endDate);
  }, [isCustomizeOpen, createdAt, dateFilter.preset, dateFilter.startDate, dateFilter.endDate]);

  // Dismiss on Escape key (equivalent to Cancel)
  useEffect(() => {
    if (!isCustomizeOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsCustomizeOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCustomizeOpen, setIsCustomizeOpen]);

  // Close desktop popover on outside pointerdown (equivalent to Cancel)
  useEffect(() => {
    if (!isCustomizeOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (desktopContainerRef.current?.contains(target)) return;
      if (mobileSheetRef.current?.contains(target)) return;
      // Only handle desktop outside clicks; mobile uses its explicit backdrop overlay
      if (typeof window !== 'undefined' && window.innerWidth >= 768) {
        setIsCustomizeOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isCustomizeOpen, setIsCustomizeOpen]);

  // Lock body scroll on mobile when bottom sheet is active (prevents iOS Safari scroll-through)
  useEffect(() => {
    if (!isCustomizeOpen || typeof document === 'undefined' || typeof window === 'undefined') return;
    if (window.innerWidth >= 768) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isCustomizeOpen]);

  const activePreset = normalizeDashboardPreset(dateFilter.preset);
  const visibleControlValue: DashboardDateFilterPreset = isCustomizeOpen ? 'custom' : activePreset;

  const handlePresetSelection = (preset: DashboardDateFilterPreset) => {
    if (preset === 'custom') {
      setIsCustomizeOpen(true);
      return;
    }

    setIsCustomizeOpen(false);
    setDateFilter({ preset });
  };

  const handleCancel = () => {
    setSubmitAttempted(false);
    setIsCustomizeOpen(false);
  };

  const validation = useMemo(() => {
    if (!defaultRange.valid) {
      return { valid: false as const, error: defaultRange.error };
    }
    return validateCustomDateRange({
      startDate: draftStartDate,
      endDate: draftEndDate,
      accountCreationDate: defaultRange.accountCreationDate,
      today: defaultRange.today
    });
  }, [defaultRange, draftStartDate, draftEndDate]);

  const handleApply = (e?: React.FormEvent) => {
    e?.preventDefault();
    setSubmitAttempted(true);

    if (!validation.valid) {
      return;
    }

    setDateFilter({
      preset: 'custom',
      startDate: validation.startDate,
      endDate: validation.endDate
    });
    setIsCustomizeOpen(false);
  };

  const historyNotice =
    defaultRange.valid
      ? `Your OVELIS history starts on ${formatHumanDate(defaultRange.accountCreationDate)}.`
      : defaultRange.error;

  const isDateRangeUnavailable = !defaultRange.valid;
  const showValidationError =
    !isDateRangeUnavailable &&
    !validation.valid &&
    (submitAttempted || Boolean(draftStartDate && draftEndDate));

  const renderRangeForm = (variant: 'desktop' | 'mobile') => {
    const fromId = variant === 'desktop' ? fromInputDesktopId : fromInputMobileId;
    const toId = variant === 'desktop' ? toInputDesktopId : toInputMobileId;

    return (
      <form onSubmit={handleApply} noValidate className="space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1d1d1f] tracking-[-0.01em]">
              Custom date range
            </h3>
            <p
              className={`mt-1 text-xs leading-relaxed ${
                isDateRangeUnavailable ? 'text-[#c92a2a]' : 'text-[#6e6e73]'
              }`}
            >
              {historyNotice}
            </p>
          </div>

          {variant === 'mobile' && (
            <button
              type="button"
              onClick={handleCancel}
              aria-label="Cancel custom date range"
              className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-xl text-[#86868b] hover:text-[#1d1d1f] hover:bg-[#f5f5f7] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor={fromId} className={LABEL_CLASS}>
              From date
            </label>
            <input
              id={fromId}
              type="date"
              value={draftStartDate}
              min={accountCreationDate ?? undefined}
              max={today}
              disabled={isDateRangeUnavailable}
              onChange={(e) => {
                setSubmitAttempted(false);
                setDraftStartDate(e.target.value);
              }}
              className={MONO_INPUT_CLASS}
            />
          </div>

          <div>
            <label htmlFor={toId} className={LABEL_CLASS}>
              To date
            </label>
            <input
              id={toId}
              type="date"
              value={draftEndDate}
              min={accountCreationDate ?? undefined}
              max={today}
              disabled={isDateRangeUnavailable}
              onChange={(e) => {
                setSubmitAttempted(false);
                setDraftEndDate(e.target.value);
              }}
              className={MONO_INPUT_CLASS}
            />
          </div>
        </div>

        {showValidationError && !validation.valid && (
          <p
            role="alert"
            className="text-xs text-[#c92a2a] font-medium leading-relaxed"
          >
            {validation.error}
          </p>
        )}

        <div className="pt-1 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleCancel}
            className={`${SECONDARY_BUTTON_CLASS} flex-1 sm:flex-none`}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!validation.valid}
            className={`${ACCENT_BUTTON_CLASS} flex-1 sm:flex-none`}
          >
            Apply
          </button>
        </div>
      </form>
    );
  };

  return (
    <>
      {/* Mobile Native Select Dropdown */}
      <div className="md:hidden">
        <select
          value={visibleControlValue}
          onChange={(e) => handlePresetSelection(e.target.value as DashboardDateFilterPreset)}
          className="w-full sm:w-44 min-h-[40px] px-3 py-1.5 text-base sm:text-xs font-medium text-[#1d1d1f] bg-[#f5f5f7] border border-transparent rounded-xl focus:outline-none focus:bg-white focus:border-[#0071e3]"
          aria-label="Filter timeline"
        >
          {DASHBOARD_DATE_FILTER_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* Desktop Segmented Control + Compact Popover */}
      <div ref={desktopContainerRef} className="hidden md:block relative">
        <SegmentedControl
          options={DASHBOARD_DATE_FILTER_OPTIONS}
          value={visibleControlValue}
          onChange={handlePresetSelection}
          ariaLabel="Dashboard date range"
          size="sm"
        />

        {isCustomizeOpen && (
          <div
            role="dialog"
            aria-label="Customize dashboard date range"
            className={`absolute ${
              popoverAlign === 'right' ? 'right-0' : 'left-0'
            } top-[calc(100%+8px)] w-[340px] max-w-[calc(100vw-2rem)] bg-white rounded-2xl border border-black/[0.08] shadow-[0_12px_36px_rgba(0,0,0,0.12)] p-4 z-40`}
          >
            {renderRangeForm('desktop')}
          </div>
        )}
      </div>

      {/* Mobile Compact Bottom Sheet (Portaled outside sticky backdrop-filter header) */}
      {isCustomizeOpen && typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 md:hidden flex items-end justify-center bg-black/35"
            onClick={handleCancel}
            role="dialog"
            aria-modal="true"
            aria-label="Customize dashboard date range"
          >
            <div
              ref={mobileSheetRef}
              onClick={(e) => e.stopPropagation()}
              className="w-full bg-white rounded-t-3xl border-t border-black/[0.08] shadow-2xl px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]"
            >
              {renderRangeForm('mobile')}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
