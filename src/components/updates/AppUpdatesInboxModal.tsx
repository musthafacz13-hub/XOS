import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Inbox } from 'lucide-react';
import { AppUpdate, AppUpdateType } from '../../types';
import { formatAppUpdateTimestamp } from '../../services/appUpdatesService';
import { useConnectivity } from '../../hooks/useOnlineStatus';
import { Modal, PRIMARY_BUTTON_CLASS } from '../ui';

interface AppUpdatesInboxModalProps {
  isOpen: boolean;
  onClose: () => void;
  updates: AppUpdate[];
  hasUnread: boolean;
  isLoading: boolean;
  error: string | null;
  onMarkAsRead: (updateId: string) => Promise<void>;
  onMarkAllAsRead: () => Promise<void>;
}

const UPDATE_TYPE_ACCENT: Record<AppUpdateType, string> = {
  'Feature Added': 'text-[#0071e3] dark:text-[#2997ff]',
  'Feature Improved': 'text-[#1f7a4c] dark:text-[#6ee7b7]',
  'Bug Fixed': 'text-[#a16207] dark:text-[#fbbf24]',
  'Feature Removed': 'text-[#6e6e73] dark:text-[#a1a1aa]',
  'Security Update': 'text-[#c92a2a] dark:text-[#f87171]'
};

export const AppUpdatesInboxModal: React.FC<AppUpdatesInboxModalProps> = ({
  isOpen,
  onClose,
  updates,
  hasUnread,
  isLoading,
  error,
  onMarkAsRead,
  onMarkAllAsRead
}) => {
  const { isOffline } = useConnectivity();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!isOpen) {
      setExpandedIds(new Set());
    }
  }, [isOpen]);

  const publishedUpdates = useMemo(
    () => updates.filter(item => item.status === 'published'),
    [updates]
  );

  const toggleDetails = (item: AppUpdate) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.add(item.id);
      }
      return next;
    });
    if (!item.isRead && !isOffline) {
      void onMarkAsRead(item.id);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Updates Inbox"
      subtitle="Official OVELIS release announcements and product notes."
      maxWidth="2xl"
      footer={
        <div className="w-full flex items-center justify-between gap-3">
          {hasUnread ? (
            <button
              type="button"
              disabled={isOffline}
              title={isOffline ? 'You are currently offline. You can view only.' : undefined}
              onClick={() => void onMarkAllAsRead()}
              className="min-h-[40px] px-1 text-xs font-medium text-[#0071e3] dark:text-[#2997ff] hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
            >
              Mark all as read
            </button>
          ) : (
            <span className="text-xs text-[#6e6e73]">All caught up</span>
          )}
          <button type="button" onClick={onClose} className={PRIMARY_BUTTON_CLASS}>
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-[#fef2f2] border border-[#c92a2a]/20 text-xs font-medium text-[#991b1b]"
          >
            {error}
          </div>
        )}

        {isLoading && publishedUpdates.length === 0 ? (
          <div className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden animate-pulse" aria-busy="true">
            {[0, 1].map(idx => (
              <div key={idx} className="p-4 sm:p-5 space-y-2.5">
                <div className="h-4 w-52 bg-[#f5f5f7] rounded-lg" />
                <div className="h-3 w-40 bg-[#f5f5f7] rounded-lg" />
                <div className="h-4 w-full bg-[#f5f5f7] rounded-lg" />
              </div>
            ))}
          </div>
        ) : publishedUpdates.length === 0 ? (
          <div className="py-12 px-4 text-center rounded-2xl border border-black/[0.06] bg-[#fbfbfd]">
            <div className="w-10 h-10 rounded-xl bg-[#f5f5f7] text-[#86868b] flex items-center justify-center mx-auto mb-3">
              <Inbox className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-[#1d1d1f]">No announcements yet</p>
            <p className="text-xs text-[#6e6e73] mt-1 max-w-sm mx-auto leading-relaxed">
              Official OVELIS releases, improvements, and fixes will appear here.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden">
            {publishedUpdates.map(item => {
              const stamp = formatAppUpdateTimestamp(item.publishedAt || item.createdAt);
              const isExpanded = expandedIds.has(item.id);
              const hasDetails = Boolean(item.changelogDetails?.trim());

              return (
                <article
                  key={item.id}
                  className={`p-4 sm:p-5 transition-colors ${
                    !item.isRead ? 'bg-[#f5f5f7]/60 dark:bg-[#2997ff]/[0.07]' : ''
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        {!item.isRead && (
                          <span
                            className="w-2 h-2 rounded-full bg-[#1d1d1f] dark:bg-[#2997ff] shrink-0"
                            aria-label="Unread announcement"
                          />
                        )}
                        <h4 className="text-[15px] font-semibold text-[#1d1d1f] leading-snug break-words">
                          <span className="font-mono tabular-nums text-[#0071e3] dark:text-[#2997ff]">
                            {item.versionLabel}
                          </span>
                          <span className="text-[#86868b] mx-1.5">—</span>
                          <span>{item.title}</span>
                        </h4>
                      </div>

                      <span className="text-[11px] font-medium text-[#86868b] shrink-0 pt-0.5 inline-flex items-center gap-1">
                        {item.isRead ? (
                          <>
                            <Check className="w-3 h-3" aria-hidden="true" />
                            <span>Read</span>
                          </>
                        ) : (
                          <span className="text-[#1d1d1f] dark:text-[#2997ff]">Unread</span>
                        )}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span className={`font-medium ${UPDATE_TYPE_ACCENT[item.updateType]}`}>
                        {item.updateType}
                      </span>
                      <span className="text-[#86868b]" aria-hidden="true">·</span>
                      <time
                        dateTime={item.publishedAt || item.createdAt}
                        className="text-[#6e6e73] font-mono tabular-nums"
                      >
                        {stamp.combinedLabel}
                      </time>
                    </div>

                    <p className="text-[13.5px] text-[#1d1d1f]/90 dark:text-[#e4e4e7] leading-relaxed pt-1 whitespace-pre-line break-words">
                      {item.description}
                    </p>

                    {hasDetails && isExpanded && (
                      <div className="mt-3 p-3.5 rounded-xl bg-[#f5f5f7] border border-black/[0.06] text-xs text-[#1d1d1f] leading-relaxed whitespace-pre-line break-words">
                        {item.changelogDetails}
                      </div>
                    )}
                  </div>

                  {(hasDetails || !item.isRead) && (
                    <div className="mt-3 flex flex-wrap items-center gap-4 pt-1">
                      {hasDetails && (
                        <button
                          type="button"
                          onClick={() => toggleDetails(item)}
                          aria-expanded={isExpanded}
                          className="min-h-[36px] inline-flex items-center gap-1 text-xs font-medium text-[#0071e3] dark:text-[#2997ff] hover:underline cursor-pointer"
                        >
                          {isExpanded ? (
                            <>
                              <span>Hide details</span>
                              <ChevronUp className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              <span>View details</span>
                              <ChevronDown className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      )}

                      {!item.isRead && (
                        <button
                          type="button"
                          disabled={isOffline}
                          title={isOffline ? 'You are currently offline. You can view only.' : undefined}
                          onClick={() => void onMarkAsRead(item.id)}
                          className="min-h-[36px] text-xs font-medium text-[#6e6e73] hover:text-[#1d1d1f] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Mark as read
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
};
