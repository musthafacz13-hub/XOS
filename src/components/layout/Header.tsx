import React from 'react';
import { Inbox } from 'lucide-react';
import { XOSLogo } from '../common/XOSLogo';

interface HeaderProps {
  unreadUpdatesCount: number;
  onOpenInbox: () => void;
}

export const Header: React.FC<HeaderProps> = React.memo(({
  unreadUpdatesCount,
  onOpenInbox
}) => {
  const hasUnread = unreadUpdatesCount > 0;

  return (
    <header className="print:hidden pt-[env(safe-area-inset-top,0px)] min-h-[calc(3.75rem+env(safe-area-inset-top,0px))] border-b border-black/[0.06] liquid-glass px-3.5 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-30">
      <div className="flex items-center gap-2 shrink-0">
        <XOSLogo size="xs" />
        <span className="font-semibold text-[15px] sm:text-base text-[#1d1d1f] tracking-[-0.02em] leading-none">
          OVELIS
        </span>
      </div>

      <button
        type="button"
        onClick={onOpenInbox}
        aria-label={hasUnread ? `App Updates Inbox (${unreadUpdatesCount} unread)` : 'App Updates Inbox'}
        title={hasUnread ? `App Updates Inbox · ${unreadUpdatesCount} unread` : 'App Updates Inbox'}
        className="relative min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-xl text-[#6e6e73] hover:text-[#1d1d1f] hover:bg-black/[0.04] active:scale-[0.97] transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]"
      >
        <Inbox className="w-[18px] h-[18px]" strokeWidth={1.85} />
        {hasUnread && (
          <span
            className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#0071e3] dark:bg-[#2997ff] ring-2 ring-white dark:ring-[#121318]"
            aria-hidden="true"
          />
        )}
      </button>
    </header>
  );
});
