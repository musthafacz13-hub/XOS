import React, { useId, useMemo } from 'react';
import { Calendar } from 'lucide-react';
import { DateFilterPreset } from '../../types';
import { formatHumanDate, isValidCalendarDateString } from '../../utils/formatters';
import { SegmentedControl, SegmentedOption } from '../ui/SegmentedControl';
import { INPUT_CLASS } from '../ui/FormControls';

export type SectionDatePreset = DateFilterPreset | 'all';

const ALL_TIME_OPTION: SegmentedOption<SectionDatePreset> = { id: 'all', label: 'All Time' };

const BASE_PERIOD_OPTIONS: ReadonlyArray<SegmentedOption<SectionDatePreset>> = [
  { id: 'today', label: 'Today' },
  { id: 'this_month', label: 'This Month' },
  { id: 'last_month', label: 'Last Month' },
  { id: 'this_year', label: 'This Year' },
  { id: 'custom', label: 'Custom' }
];

export function formatSectionPeriodLabel(
  preset: SectionDatePreset,
  customStart?: string,
  customEnd?: string
): string {
  switch (preset) {
    case 'all':
      return 'All Time';
    case 'today':
      return 'Today';
    case 'this_month':
      return 'This Month';
    case 'last_month':
      return 'Last Month';
    case 'this_year':
      return 'This Year';
    case 'custom': {
      const start = customStart?.trim() || '';
      const end = customEnd?.trim() || '';
      const hasStart = Boolean(start && isValidCalendarDateString(start));
      const hasEnd = Boolean(end && isValidCalendarDateString(end));
      if (hasStart && hasEnd) {
        if (start === end) return formatHumanDate(start);
        return `${formatHumanDate(start)} – ${formatHumanDate(end)}`;
      }
      if (hasStart) return `From ${formatHumanDate(start)}`;
      if (hasEnd) return `Until ${formatHumanDate(end)}`;
      return 'Custom Range';
    }
    default:
      return 'All Time';
  }
}

interface SectionDateFilterBarProps {
  preset: SectionDatePreset;
  onPresetChange: (preset: SectionDatePreset) => void;
  customStart: string;
  customEnd: string;
  onCustomStartChange: (value: string) => void;
  onCustomEndChange: (value: string) => void;
  includeAllTime?: boolean;
  ariaLabel?: string;
  rightSlot?: React.ReactNode;
  className?: string;
}

export const SectionDateFilterBar: React.FC<SectionDateFilterBarProps> = ({
  preset,
  onPresetChange,
  customStart,
  customEnd,
  onCustomStartChange,
  onCustomEndChange,
  includeAllTime = true,
  ariaLabel = 'Filter by date range',
  rightSlot,
  className = ''
}) => {
  const startInputId = useId();
  const endInputId = useId();

  const options = useMemo(
    () => (includeAllTime ? [ALL_TIME_OPTION, ...BASE_PERIOD_OPTIONS] : BASE_PERIOD_OPTIONS),
    [includeAllTime]
  );

  const periodLabel = formatSectionPeriodLabel(preset, customStart, customEnd);
  const hasInvalidCustomOrder =
    preset === 'custom' &&
    Boolean(customStart) &&
    Boolean(customEnd) &&
    customStart > customEnd;

  return (
    <div className={`space-y-2.5 ${className}`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0">
          {/* Mobile Native Select */}
          <div className="md:hidden flex-1 sm:flex-initial">
            <select
              value={preset}
              onChange={(e) => onPresetChange(e.target.value as SectionDatePreset)}
              aria-label={ariaLabel}
              className="w-full sm:w-44 min-h-[40px] px-3 py-1.5 text-base sm:text-xs font-medium text-[#1d1d1f] bg-[#f5f5f7] border border-transparent rounded-xl focus:outline-none focus:bg-white focus:border-[#0071e3]"
            >
              {options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Desktop / Tablet Segmented Control */}
          <div className="hidden md:block">
            <SegmentedControl
              options={options}
              value={preset}
              onChange={onPresetChange}
              ariaLabel={ariaLabel}
              size="sm"
            />
          </div>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-3 text-xs text-[#6e6e73]">
          <span className="inline-flex items-center gap-1.5 font-medium truncate">
            <Calendar className="w-3.5 h-3.5 text-[#86868b] shrink-0" />
            <span className="truncate">{periodLabel}</span>
          </span>
          {rightSlot}
        </div>
      </div>

      {preset === 'custom' && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3 rounded-2xl bg-[#fbfbfd] border border-black/[0.06]">
          <div className="flex items-center gap-2 flex-1 sm:flex-initial">
            <label htmlFor={startInputId} className="text-xs font-medium text-[#6e6e73] shrink-0">
              From
            </label>
            <input
              id={startInputId}
              type="date"
              value={customStart}
              onChange={(e) => onCustomStartChange(e.target.value)}
              aria-label="Custom start date"
              className={`${INPUT_CLASS} sm:w-40`}
            />
          </div>
          <span className="hidden sm:inline text-xs text-[#86868b]">to</span>
          <div className="flex items-center gap-2 flex-1 sm:flex-initial">
            <label htmlFor={endInputId} className="text-xs font-medium text-[#6e6e73] shrink-0">
              To
            </label>
            <input
              id={endInputId}
              type="date"
              value={customEnd}
              onChange={(e) => onCustomEndChange(e.target.value)}
              aria-label="Custom end date"
              className={`${INPUT_CLASS} sm:w-40`}
            />
          </div>
          {hasInvalidCustomOrder && (
            <span role="alert" className="text-xs font-medium text-[#c92a2a]">
              Start date should be on or before end date.
            </span>
          )}
        </div>
      )}
    </div>
  );
};
