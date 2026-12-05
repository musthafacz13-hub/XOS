import React from 'react';
import { Plus } from 'lucide-react';
import { DateRangeFilter, UserSettings } from '../../types';
import { ActiveTab, NAV_ITEMS } from './Sidebar';
import { XOSLogo } from '../common/XOSLogo';
import { OvelisAiLogo } from '../ai/JarvisLogo';
import { XOSModuleIcon } from '../icons/XOSIcons';
import { DashboardDateFilterControl } from './DashboardDateFilterControl';

interface HeaderProps {
  activeTab: ActiveTab;
  dateFilter: DateRangeFilter;
  setDateFilter: React.Dispatch<React.SetStateAction<DateRangeFilter>>;
  isDateCustomizeOpen: boolean;
  setIsDateCustomizeOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onOpenQuickAction: () => void;
  settings: UserSettings;
  isAiActive?: boolean;
}

export const Header: React.FC<HeaderProps> = React.memo(({
  activeTab,
  dateFilter,
  setDateFilter,
  isDateCustomizeOpen,
  setIsDateCustomizeOpen,
  onOpenQuickAction,
  isAiActive = false
}) => {
  const isOvelisAi = activeTab === 'ai-agent';
  const activeNavItem = NAV_ITEMS.find(item => item.id === activeTab);
  const title = isOvelisAi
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

  return (
    <header className="print:hidden pt-[env(safe-area-inset-top,0px)] min-h-[calc(4rem+env(safe-area-inset-top,0px))] border-b border-black/[0.06] liquid-glass px-4 sm:px-6 flex items-center justify-between gap-3 sticky top-0 z-20">
      {/* Title & Section Identity */}
      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
        {isOvelisAi ? (
          <OvelisAiLogo size="sm" active={isAiActive} />
        ) : (
          <>
            <XOSLogo size="xs" className="md:hidden" />
            <span className="hidden md:inline-flex items-center justify-center w-7 h-7 rounded-lg bg-[#e8f2ff] text-[#0071e3] shrink-0">
              <XOSModuleIcon
                name={activeTab === 'savings' ? 'goals' : activeTab}
                isActive
                size={16}
              />
            </span>
          </>
        )}
        <h1 className="text-[17px] sm:text-lg font-semibold text-[#1d1d1f] tracking-[-0.015em] truncate leading-none">
          {title}
        </h1>
        {!isOvelisAi && (
          <span className="hidden lg:inline-block text-xs text-[#86868b] font-normal pl-2.5 border-l border-black/[0.08]">
            {todayStr}
          </span>
        )}
      </div>

      {/* Date Filter & Quick Action (omitted on OVELIS AI header) */}
      {!isOvelisAi && (
        <div className="flex items-center gap-2.5 shrink-0">
          {showDateFilter && (
            <DashboardDateFilterControl
              dateFilter={dateFilter}
              setDateFilter={setDateFilter}
              isCustomizeOpen={isDateCustomizeOpen}
              setIsCustomizeOpen={setIsDateCustomizeOpen}
            />
          )}

          <button
            onClick={() => onOpenQuickAction()}
            type="button"
            className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 sm:px-4 rounded-xl bg-[#0071e3] hover:bg-[#0077ed] active:scale-[0.985] text-white text-[13px] font-medium transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]"
            aria-label="Log New Activity"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">Log Activity</span>
            <span className="sm:hidden">Log</span>
          </button>
        </div>
      )}
    </header>
  );
});
