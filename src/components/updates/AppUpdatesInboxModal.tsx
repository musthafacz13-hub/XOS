import React, { useEffect, useMemo, useState } from 'react';
import { CheckCheck, ChevronDown, ChevronUp, Inbox, RefreshCw } from 'lucide-react';
import {
  APP_UPDATE_TYPES,
  AppUpdate,
  AppUpdateStatus,
  AppUpdateType,
  SaveAppUpdateInput
} from '../../types';
import { formatAppUpdateTimestamp } from '../../services/appUpdatesService';
import {
  Modal,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  SegmentedControl
} from '../ui';
import { AppUpdatesPublisherPanel } from './AppUpdatesPublisherPanel';

interface AppUpdatesInboxModalProps {
  isOpen: boolean;
  onClose: () => void;
  updates: AppUpdate[];
  unreadCount: number;
  isPublisher: boolean;
  isLoading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onMarkAsRead: (updateId: string) => Promise<void>;
  onMarkAllAsRead: () => Promise<void>;
  onSaveUpdate: (input: SaveAppUpdateInput) => Promise<AppUpdate>;
  onSetStatus: (updateId: string, status: AppUpdateStatus) => Promise<AppUpdate>;
}

const UPDATE_TYPE_ACCENT: Record<AppUpdateType, string> = {
  'Feature Added': 'text-[#0071e3] dark:text-[#2997ff]',
  'Feature Improved': 'text-[#1f7a4c] dark:text-[#6ee7b7]',
  'Bug Fixed': 'text-[#a16207] dark:text-[#fbbf24]',
  'Feature Removed': 'text-[#6e6e73] dark:text-[#a1a1aa]',
  'Security Update': 'text-[#c92a2a] dark:text-[#f87171]'
};

const UPDATE_TYPE_DOT: Record<AppUpdateType, string> = {
  'Feature Added': 'bg-[#0071e3] dark:bg-[#2997ff]',
  'Feature Improved': 'bg-[#1f7a4c] dark:bg-[#6ee7b7]',
  'Bug Fixed': 'bg-[#a16207] dark:bg-[#fbbf24]',
  'Feature Removed': 'bg-[#86868b]',
  'Security Update': 'bg-[#c92a2a] dark:bg-[#f87171]'
};

export const AppUpdatesInboxModal: React.FC<AppUpdatesInboxModalProps> = ({
  isOpen,
  onClose,
  updates,
  unreadCount,
  isPublisher,
  isLoading,
  error,
  onRefresh,
  onMarkAsRead,
  onMarkAllAsRead,
  onSaveUpdate,
  onSetStatus
}) => {
  const [viewMode, setViewMode] = useState<'inbox' | 'publish'>('inbox');
  const [selectedType, setSelectedType] = useState<'all' | AppUpdateType>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (isOpen) {
      setViewMode('inbox');
      setSelectedType('all');
    }
  }, [isOpen]);

  const publishedUpdates = useMemo(() => {
    return updates.filter(item => {
      if (item.status !== 'published') return false;
      if (selectedType !== 'all' && item.updateType !== selectedType) return false;
      return true;
    });
  }, [updates, selectedType]);

  const toggleExpand = (item: AppUpdate) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.add(item.id);
      }
      return next;
    });
    if (!item.isRead) {
      void onMarkAsRead(item.id);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="App Updates Inbox"
      subtitle="Official OVELIS version releases, improvements, bug fixes, and security updates."
      maxWidth="2xl"
      footer={
        <div className="w-full flex items-center justify-between gap-3">
          <span className="text-xs text-[#6e6e73] font-mono tabular-nums">
            {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'}
          </span>
          <button type="button" onClick={onClose} className={PRIMARY_BUTTON_CLASS}>
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Top Controls Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          {isPublisher ? (
            <SegmentedControl
              options={[
                { id: 'inbox' as const, label: 'Inbox Feed' },
                { id: 'publish' as const, label: 'Publish & Manage' }
              ]}
              value={viewMode}
              onChange={setViewMode}
              ariaLabel="App Updates Inbox Mode"
            />
          ) : (
            <select
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value as 'all' | AppUpdateType)}
              aria-label="Filter updates by type"
              className={`${SELECT_CLASS} sm:w-56 min-h-[40px] py-1.5`}
            >
              <option value="all">All Update Types</option>
              {APP_UPDATE_TYPES.map(typeOpt => (
                <option key={typeOpt} value={typeOpt}>
                  {typeOpt}
                </option>
              ))}
            </select>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {isPublisher && viewMode === 'inbox' && (
              <select
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value as 'all' | AppUpdateType)}
                aria-label="Filter updates by type"
                className={`${SELECT_CLASS} sm:w-48 min-h-[40px] py-1.5`}
              >
                <option value="all">All Update Types</option>
                {APP_UPDATE_TYPES.map(typeOpt => (
                  <option key={typeOpt} value={typeOpt}>
                    {typeOpt}
                  </option>
                ))}
              </select>
            )}

            {viewMode === 'inbox' && unreadCount > 0 && (
              <button
                type="button"
                onClick={() => void onMarkAllAsRead()}
                className={SECONDARY_BUTTON_CLASS}
              >
                <CheckCheck className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#2997ff]" />
                <span>Mark all as read</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={isLoading}
              aria-label="Refresh app updates"
              className={SECONDARY_BUTTON_CLASS}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-[#fef2f2] border border-[#c92a2a]/20 text-xs font-medium text-[#991b1b]">
            {error}
          </div>
        )}

        {/* Publisher Interface (visible strictly when backend authorizes publisher) */}
        {isPublisher && viewMode === 'publish' ? (
          <AppUpdatesPublisherPanel
            updates={updates}
            onSaveUpdate={onSaveUpdate}
            onSetStatus={onSetStatus}
          />
        ) : publishedUpdates.length === 0 ? (
          <div className="py-12 px-4 text-center rounded-2xl border border-black/[0.06] bg-[#fbfbfd]">
            <div className="w-10 h-10 rounded-xl bg-[#f5f5f7] text-[#86868b] flex items-center justify-center mx-auto mb-3">
              <Inbox className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-[#1d1d1f]">
              {selectedType === 'all' ? 'No published updates yet' : `No ${selectedType} updates yet`}
            </p>
            <p className="text-xs text-[#6e6e73] mt-1 max-w-sm mx-auto leading-relaxed">
              Release notes, new features, bug fixes, and security announcements from OVELIS will appear here.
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
                    !item.isRead ? 'bg-[#e8f2ff]/35 dark:bg-[#2997ff]/[0.07]' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      {/* Version + Title Heading */}
                      <div className="flex items-center gap-2 min-w-0">
                        {!item.isRead && (
                          <span
                            className="w-2 h-2 rounded-full bg-[#0071e3] dark:bg-[#2997ff] shrink-0"
                            aria-label="Unread update"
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

                      {/* Typographic Metadata Row (Zero Pill Containers) */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className={`inline-flex items-center gap-1.5 font-medium ${UPDATE_TYPE_ACCENT[item.updateType]}`}>
                          <span className={`w-1.5 h-1.5 rounded-xs ${UPDATE_TYPE_DOT[item.updateType]}`} aria-hidden="true" />
                          {item.updateType}
                        </span>
                        <span className="text-[#86868b]" aria-hidden="true">·</span>
                        <span className="text-[#6e6e73] font-mono tabular-nums">
                          Published: {stamp.combinedLabel}
                        </span>
                      </div>

                      {/* Main Description */}
                      <p className="text-[13.5px] text-[#1d1d1f]/90 dark:text-[#e4e4e7] leading-relaxed pt-1 whitespace-pre-line break-words">
                        {item.description}
                      </p>

                      {/* Optional Expandable Changelog Details */}
                      {hasDetails && isExpanded && (
                        <div className="mt-3 p-3.5 rounded-xl bg-[#f5f5f7] border border-black/[0.06] text-xs text-[#1d1d1f] leading-relaxed whitespace-pre-line break-words">
                          {item.changelogDetails}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Row Actions */}
                  {(hasDetails || !item.isRead) && (
                    <div className="mt-3 flex flex-wrap items-center gap-3 pt-2">
                      {hasDetails && (
                        <button
                          type="button"
                          onClick={() => toggleExpand(item)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#0071e3] dark:text-[#2997ff] hover:underline cursor-pointer"
                        >
                          {isExpanded ? (
                            <>
                              <span>Hide changelog details</span>
                              <ChevronUp className="w-3.5 h-3.5" />
                            </>
                          ) : (
                            <>
                              <span>View changelog details</span>
                              <ChevronDown className="w-3.5 h-3.5" />
                            </>
                          )}
                        </button>
                      )}

                      {!item.isRead && (
                        <button
                          type="button"
                          onClick={() => void onMarkAsRead(item.id)}
                          className="text-xs font-medium text-[#6e6e73] hover:text-[#1d1d1f] cursor-pointer"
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
