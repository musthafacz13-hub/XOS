import React, { useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import type { FetchTableError } from '../../services/repository';
import { connectivityManager } from '../../services/connectivityManager';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { ACCENT_BUTTON_CLASS } from '../ui';

export function getSectionFetchError(
  fetchErrors: FetchTableError[] | undefined,
  tables: string[]
): string | null {
  if (!Array.isArray(fetchErrors) || fetchErrors.length === 0 || tables.length === 0) {
    return null;
  }
  const tableSet = new Set(tables);
  const matching = fetchErrors.filter(err => tableSet.has(err.table));
  if (matching.length === 0) {
    return null;
  }
  const uniqueMessages = Array.from(
    new Set(matching.map(err => err.message?.trim()).filter(Boolean))
  );
  return uniqueMessages[0] || 'Unable to load records from the server. Check your connection and try again.';
}

interface SectionErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => Promise<unknown> | void;
  variant?: 'card' | 'banner' | 'compact';
  className?: string;
}

export const SectionErrorState: React.FC<SectionErrorStateProps> = ({
  title = 'Unable to load records',
  message,
  onRetry,
  variant = 'card',
  className = ''
}) => {
  const [isRetrying, setIsRetrying] = useState(false);
  const { isOffline } = useConnectivity();

  const handleRetry = async () => {
    if (!onRetry || isRetrying) return;
    setIsRetrying(true);
    try {
      if (isOffline) {
        const reachable = await connectivityManager.checkConnectivityNow();
        if (!reachable) {
          return;
        }
      }
      await onRetry();
    } finally {
      setIsRetrying(false);
    }
  };

  if (variant === 'banner') {
    return (
      <div
        role="alert"
        className={`p-3.5 rounded-2xl bg-[#fef2f2] border border-[#c92a2a]/20 text-[#991b1b] text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3 ${className}`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <AlertCircle className="w-4 h-4 text-[#c92a2a] mt-0.5 shrink-0" />
          <div className="min-w-0">
            <span className="font-medium block">{title}</span>
            <span className="text-xs opacity-90 break-words">{message}</span>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            disabled={isRetrying}
            onClick={() => {
              void handleRetry();
            }}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-xl bg-white border border-[#c92a2a]/20 hover:bg-[#fee2e2]/60 text-[#991b1b] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
            <span>{isRetrying ? 'Retrying...' : 'Retry'}</span>
          </button>
        )}
      </div>
    );
  }

  if (variant === 'compact') {
    return (
      <div
        role="alert"
        className={`py-6 px-4 text-center rounded-2xl border border-[#c92a2a]/20 bg-[#fef2f2]/60 flex flex-col items-center justify-center gap-2.5 ${className}`}
      >
        <AlertCircle className="w-5 h-5 text-[#c92a2a]" />
        <div className="space-y-1 max-w-sm">
          <p className="text-sm font-semibold text-[#1d1d1f]">{title}</p>
          <p className="text-xs text-[#6e6e73] leading-relaxed">{message}</p>
        </div>
        {onRetry && (
          <button
            type="button"
            disabled={isRetrying}
            onClick={() => {
              void handleRetry();
            }}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
            <span>{isRetrying ? 'Retrying...' : 'Retry'}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={`p-8 sm:p-10 text-center rounded-2xl border border-[#c92a2a]/20 bg-white flex flex-col items-center justify-center space-y-3 ${className}`}
    >
      <div className="w-11 h-11 rounded-2xl bg-[#fef2f2] flex items-center justify-center text-[#c92a2a] shrink-0">
        <AlertCircle className="w-5 h-5" />
      </div>
      <div className="space-y-1 max-w-md">
        <h3 className="font-semibold text-base text-[#1d1d1f] tracking-[-0.015em]">
          {title}
        </h3>
        <p className="text-[13px] sm:text-sm text-[#6e6e73] leading-relaxed">
          {message}
        </p>
      </div>
      {onRetry && (
        <div className="pt-1">
          <button
            type="button"
            disabled={isRetrying}
            onClick={() => {
              void handleRetry();
            }}
            className={ACCENT_BUTTON_CLASS}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
            <span>{isRetrying ? 'Retrying...' : 'Retry'}</span>
          </button>
        </div>
      )}
    </div>
  );
};
