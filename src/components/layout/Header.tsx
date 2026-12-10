import React from 'react';
import { Inbox, Moon, Sun } from 'lucide-react';
import { DateRangeFilter, UserSettings } from '../../types';
import { ActiveTab, NAV_ITEMS } from './Sidebar';
import { XOSLogo } from '../common/XOSLogo';
import { OvelisAiLogo } from '../ai/JarvisLogo';
import { XOSModuleIcon } from '../icons/XOSIcons';
import { DashboardDateFilterControl } from './DashboardDateFilterControl';
import { useTheme } from '../../context/ThemeContext';

interface HeaderProps {
  activeTab: ActiveTab;
  dateFilter: DateRangeFilter;
  setDateFilter: React.Dispatch<React.SetStateAction<DateRangeFilter>>;
  isDateCustomizeOpen: boolean;
  setIsDateCustomizeOpen: React.Dispatch<React.SetStateAction<boolean>>;
  unreadUpdatesCount: number;
  onOpenInbox: () => void;
  settings: UserSettings;
  isAiActive?: boolean;
}

export const Header: React.FC<HeaderProps> = React.memo(({
  activeTab,
  dateFilter,
  setDateFilter,
  isDateCustomizeOpen,
  setIsDateCustomizeOpen,
  unreadUpdatesCount,
  onOpenInbox,
  isAiActive = false
}) => {
  const { theme, toggleTheme } = useTheme();
  const isOvelisAi = activeTab === 'ai-agent';
  const activeNavItem = NAV_ITEMS.find(item => item.id === activeTab);
  const sectionTitle = isOvelisAi
    ? 'OVELIS AI'
    : activeTab === 'savings'
      ? 'Goals & Savings'
      : (activeNavItem ? activeNavItem.label : 'Dashboard');

  const todayStr = new Date().toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  });

  const showDateFilter = activeTab === 'dashboard';
  const hasUnread = unreadUpdatesCount > 0;

  return (
    <header className="print:hidden pt-[env(safe-area-inset-top,0px)] min-h-[calc(3.75rem+env(safe-area-inset-top,0px))] border-b border-black/[0.06] liquid-glass px-3.5 sm:px-6 flex items-center justify-between gap-2.5 sm:gap-3 sticky top-0 z-30">
      {/* Global Brand Identity + Inbox Trigger + Active Section */}
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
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

        {/* Current Section Context (Tablet & Desktop) */}
        <div className="hidden sm:flex items-center gap-2.5 min-w-0 pl-2.5 border-l border-black/[0.08]">
          {isOvelisAi ? (
            <OvelisAiLogo size="sm" active={isAiActive} />
          ) : (
            <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[#e8f2ff] text-[#0071e3] shrink-0">
              <XOSModuleIcon
                name={activeTab === 'savings' ? 'goals' : activeTab}
                isActive
                size={14}
              />
            </span>
          )}
          <h1 className="text-[14px] font-medium text-[#1d1d1f] tracking-[-0.01em] truncate leading-none">
            {sectionTitle}
          </h1>
          {!isOvelisAi && (
            <span className="hidden lg:inline-block text-xs text-[#86868b] font-normal pl-2.5 border-l border-black/[0.08]">
              {todayStr}
            </span>
          )}
        </div>
      </div>

      {/* Right Global Controls: Dashboard Date Filter & Light/Dark Theme Toggle */}
      <div className="flex items-center gap-2 shrink-0">
        {showDateFilter && (
          <DashboardDateFilterControl
            dateFilter={dateFilter}
            setDateFilter={setDateFilter}
            isCustomizeOpen={isDateCustomizeOpen}
            setIsCustomizeOpen={setIsDateCustomizeOpen}
          />
        )}

        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-xl border border-black/[0.08] bg-white hover:bg-[#f5f5f7] text-[#6e6e73] hover:text-[#1d1d1f] active:scale-[0.97] transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]"
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4" strokeWidth={1.85} />
          ) : (
            <Moon className="w-4 h-4" strokeWidth={1.85} />
          )}
        </button>
      </div>
    </header>
  );
});
