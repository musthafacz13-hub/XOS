import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  PauseCircle,
  ShieldAlert
} from 'lucide-react';

export type AdminTone = 'positive' | 'warning' | 'danger' | 'neutral' | 'accent';

const TONE_CLASSES: Record<AdminTone, string> = {
  positive: 'text-[#1f7a4c]',
  warning: 'text-[#a16207]',
  danger: 'text-[#c92a2a]',
  accent: 'text-[#0071e3]',
  neutral: 'text-[#6e6e73]'
};

interface AdminStatusLabelProps {
  label: string;
  tone?: AdminTone;
  className?: string;
}

/**
 * Clean unboxed semantic status indicator paired with Lucide icon + explicit text label
 * (zero pill capsules, zero pulsing dot clutter).
 */
export const AdminStatusLabel: React.FC<AdminStatusLabelProps> = ({
  label,
  tone = 'neutral',
  className = ''
}) => {
  const Icon =
    tone === 'positive'
      ? CheckCircle2
      : tone === 'warning'
        ? Clock
        : tone === 'danger'
          ? ShieldAlert
          : tone === 'accent'
            ? Info
            : PauseCircle;

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
};

interface AdminPlaceholderBannerProps {
  sectionLabel: string;
  onShowEmpty?: () => void;
  isEmpty?: boolean;
  onShowSample?: () => void;
}

export const AdminPlaceholderNotice: React.FC<AdminPlaceholderBannerProps> = ({
  sectionLabel,
  isEmpty = false,
  onShowEmpty,
  onShowSample
}) => {
  return (
    <div className="rounded-xl border border-black/[0.08] bg-[#fbfbfd] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6e6e73]">
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle className="w-3.5 h-3.5 text-[#0071e3] shrink-0" aria-hidden="true" />
        <span className="truncate sm:whitespace-normal">
          <strong className="font-semibold text-[#1d1d1f]">Phase 1 UI Preview</strong>
          <span className="mx-1.5 text-[#86868b]" aria-hidden="true">·</span>
          <span>
            {sectionLabel} displays clearly labeled frontend placeholder figures; live Supabase &amp; backend admin APIs are not connected.
          </span>
        </span>
      </div>

      {onShowEmpty && onShowSample && (
        <button
          type="button"
          onClick={isEmpty ? onShowSample : onShowEmpty}
          className="text-xs font-medium text-[#0071e3] hover:text-[#0077ed] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3] rounded"
        >
          {isEmpty ? 'Restore sample preview' : 'Preview empty state'}
        </button>
      )}
    </div>
  );
};

interface AdminEmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export const AdminEmptyState: React.FC<AdminEmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction
}) => (
  <div className="rounded-2xl border border-black/[0.08] bg-white px-6 py-12 text-center flex flex-col items-center justify-center gap-3">
    <div className="w-11 h-11 rounded-2xl bg-[#f5f5f7] text-[#6e6e73] flex items-center justify-center">
      {icon}
    </div>
    <div className="space-y-1 max-w-md">
      <h3 className="text-[15px] font-semibold text-[#1d1d1f]">{title}</h3>
      <p className="text-xs text-[#6e6e73] leading-relaxed">{description}</p>
    </div>
    {actionLabel && onAction && (
      <button
        type="button"
        onClick={onAction}
        className="mt-1 min-h-[40px] px-4 py-2 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium transition-colors cursor-pointer"
      >
        {actionLabel}
      </button>
    )}
  </div>
);
