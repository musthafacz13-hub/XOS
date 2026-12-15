import React from 'react';
import { Wifi, WifiOff, X } from 'lucide-react';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { useXOSData } from '../../hooks/useXOSData';
import { connectivityManager } from '../../services/connectivityManager';

function formatLastSyncedTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;

  const sameDay =
    parsed.toDateString() === new Date().toDateString();

  return sameDay
    ? parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : parsed.toLocaleDateString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
}

export const OfflineIndicator: React.FC = () => {
  const { isOffline, justReconnected } = useConnectivity();
  const { offlineCacheState } = useXOSData();

  if (!isOffline && !justReconnected) {
    return null;
  }

  const lastSyncedLabel = formatLastSyncedTimestamp(offlineCacheState.lastSyncedAt);

  if (justReconnected && !isOffline) {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="online-recovery-banner"
        className="print:hidden pointer-events-none fixed top-[max(0.75rem,env(safe-area-inset-top,0px))] left-0 right-0 z-50 flex justify-center px-3"
      >
        <div className="pointer-events-auto inline-flex items-center gap-2.5 max-w-full rounded-xl bg-white dark:bg-[#1c1e24] text-[#1d1d1f] dark:text-[#f5f5f7] px-3.5 py-2 text-xs font-medium shadow-md border border-black/[0.12] dark:border-white/[0.16]">
          <Wifi className="w-3.5 h-3.5 text-[#1d1d1f] dark:text-[#f5f5f7] shrink-0" aria-hidden="true" />
          <span>Back online</span>
          <button
            type="button"
            onClick={() => connectivityManager.dismissReconnectedNotice()}
            aria-label="Dismiss online notice"
            className="min-h-[32px] min-w-[32px] -my-1 -mr-1 inline-flex items-center justify-center rounded-lg text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-readonly-banner"
      className="print:hidden pointer-events-none fixed top-[max(0.75rem,env(safe-area-inset-top,0px))] left-0 right-0 z-50 flex justify-center px-3"
    >
      <div className="pointer-events-auto flex items-center gap-2.5 max-w-[min(calc(100vw-1.5rem),28rem)] rounded-xl bg-[#1d1d1f] dark:bg-[#272a33] text-white px-3.5 py-2.5 text-xs shadow-lg border border-black/15 dark:border-white/15">
        <WifiOff className="w-4 h-4 text-white/90 shrink-0" aria-hidden="true" />
        <div className="min-w-0 text-left leading-snug">
          <span className="font-semibold block">You are currently offline</span>
          <span className="text-white/80 block mt-0.5">
            You can view only. Adding, editing and deleting are unavailable.
          </span>
          {lastSyncedLabel && (
            <span className="block text-[11px] text-white/65 font-mono tabular-nums mt-0.5">
              Last updated {lastSyncedLabel}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
