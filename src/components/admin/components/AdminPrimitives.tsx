import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Database,
  Info,
  Loader2,
  PauseCircle,
  RefreshCw,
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
 * Clean unboxed semantic status indicator paired with Lucide icon + explicit text label.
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

interface AdminUnavailableNoticeProps {
  title: string;
  description: string;
}

export const AdminUnavailableNotice: React.FC<AdminUnavailableNoticeProps> = ({
  title,
  description
}) => (
  <div className="rounded-xl border border-black/[0.08] bg-[#fbfbfd] px-4 py-3 flex items-start gap-2.5 text-xs text-[#6e6e73]">
    <Database className="w-4 h-4 text-[#0071e3] shrink-0 mt-0.5" aria-hidden="true" />
    <div>
      <strong className="font-semibold text-[#1d1d1f]">{title}</strong>
      <p className="mt-0.5 leading-relaxed">{description}</p>
    </div>
  </div>
);

interface AdminLoadingStateProps {
  label?: string;
}

export const AdminLoadingState: React.FC<AdminLoadingStateProps> = ({
  label = 'Loading live metrics from Supabase...'
}) => (
  <div
    aria-busy="true"
    className="rounded-2xl border border-black/[0.08] bg-white px-6 py-12 text-center flex flex-col items-center justify-center gap-3"
  >
    <Loader2 className="w-6 h-6 animate-spin text-[#0071e3]" aria-hidden="true" />
    <p className="text-xs text-[#6e6e73]">{label}</p>
  </div>
);

interface AdminErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
}

export const AdminErrorState: React.FC<AdminErrorStateProps> = ({
  title = 'Unable to load Supabase data',
  message,
  onRetry
}) => (
  <div
    role="alert"
    className="rounded-2xl border border-[#c92a2a]/20 bg-[#fef2f2]/60 px-6 py-8 text-center flex flex-col items-center justify-center gap-3"
  >
    <div className="w-10 h-10 rounded-2xl bg-[#fef2f2] text-[#c92a2a] flex items-center justify-center">
      <AlertCircle className="w-5 h-5" aria-hidden="true" />
    </div>
    <div className="space-y-1 max-w-md">
      <h3 className="text-[15px] font-semibold text-[#1d1d1f]">{title}</h3>
      <p className="text-xs text-[#6e6e73] leading-relaxed">{message}</p>
    </div>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="mt-1 min-h-[40px] px-4 py-2 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        <span>Retry</span>
      </button>
    )}
  </div>
);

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
