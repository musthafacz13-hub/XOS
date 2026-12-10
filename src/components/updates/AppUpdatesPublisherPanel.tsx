import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Archive, CheckCircle2, Edit3, Plus, Send } from 'lucide-react';
import {
  APP_UPDATE_TYPES,
  AppUpdate,
  AppUpdateStatus,
  AppUpdateType,
  SaveAppUpdateInput
} from '../../types';
import {
  formatAppUpdateTimestamp,
  getSuggestedNextVersionNumber
} from '../../services/appUpdatesService';
import {
  ACCENT_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
  SELECT_CLASS,
  TEXTAREA_CLASS
} from '../ui';

interface AppUpdatesPublisherPanelProps {
  updates: AppUpdate[];
  onSaveUpdate: (input: SaveAppUpdateInput) => Promise<AppUpdate>;
  onSetStatus: (updateId: string, status: AppUpdateStatus) => Promise<AppUpdate>;
}

export const AppUpdatesPublisherPanel: React.FC<AppUpdatesPublisherPanelProps> = ({
  updates,
  onSaveUpdate,
  onSetStatus
}) => {
  const formId = useId();
  const suggestedVersion = useMemo(() => getSuggestedNextVersionNumber(updates), [updates]);

  const [editingUpdate, setEditingUpdate] = useState<AppUpdate | null>(null);
  const [versionInput, setVersionInput] = useState<string>(String(suggestedVersion));
  const [updateType, setUpdateType] = useState<AppUpdateType>('Feature Added');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [changelogDetails, setChangelogDetails] = useState('');

  const [submittingMode, setSubmittingMode] = useState<AppUpdateStatus | null>(null);
  const isSubmittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!editingUpdate) {
      setVersionInput(String(suggestedVersion));
    }
  }, [suggestedVersion, editingUpdate]);

  const resetForm = () => {
    setEditingUpdate(null);
    setVersionInput(String(suggestedVersion));
    setUpdateType('Feature Added');
    setTitle('');
    setDescription('');
    setChangelogDetails('');
    setError(null);
  };

  const startEdit = (item: AppUpdate) => {
    setEditingUpdate(item);
    setVersionInput(String(item.versionNumber));
    setUpdateType(item.updateType);
    setTitle(item.title);
    setDescription(item.description);
    setChangelogDetails(item.changelogDetails || '');
    setError(null);
    setFeedback(null);
  };

  const handleSave = async (targetStatus: AppUpdateStatus) => {
    if (isSubmittingRef.current || submittingMode) return;

    const parsedVersion = Number.parseInt(versionInput.trim(), 10);
    if (!Number.isInteger(parsedVersion) || parsedVersion < 1) {
      setError('Version number must be a positive whole number (e.g. 1, 2, 3 for V1, V2, V3).');
      return;
    }

    if (!title.trim()) {
      setError('Update title is required.');
      return;
    }

    if (!description.trim()) {
      setError('Update description is required.');
      return;
    }

    isSubmittingRef.current = true;
    setSubmittingMode(targetStatus);
    setError(null);
    setFeedback(null);

    try {
      const saved = await onSaveUpdate({
        id: editingUpdate?.id,
        versionNumber: parsedVersion,
        title: title.trim(),
        description: description.trim(),
        updateType,
        changelogDetails: changelogDetails.trim() || undefined,
        status: targetStatus
      });
      setFeedback(
        targetStatus === 'published'
          ? `${saved.versionLabel} published to all users.`
          : targetStatus === 'archived'
            ? `${saved.versionLabel} moved to archive.`
            : `${saved.versionLabel} saved as draft.`
      );
      resetForm();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save app update.');
    } finally {
      isSubmittingRef.current = false;
      setSubmittingMode(null);
    }
  };

  const handleQuickStatus = async (item: AppUpdate, nextStatus: AppUpdateStatus) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setError(null);
    setFeedback(null);
    try {
      await onSetStatus(item.id, nextStatus);
      setFeedback(
        nextStatus === 'published'
          ? `${item.versionLabel} is now live.`
          : nextStatus === 'archived'
            ? `${item.versionLabel} archived.`
            : `${item.versionLabel} moved back to draft.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not change status.');
    } finally {
      isSubmittingRef.current = false;
    }
  };

  const previewVersion = Number.parseInt(versionInput.trim(), 10);
  const versionBadgeText = Number.isInteger(previewVersion) && previewVersion >= 1 ? `V${previewVersion}` : 'V?';

  return (
    <div className="space-y-6">
      {/* Compose / Edit Form */}
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave('published');
        }}
        className="rounded-2xl border border-black/[0.08] bg-[#fbfbfd] dark:bg-[#16181d] p-4 sm:p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-[#1d1d1f]">
              {editingUpdate ? `Editing ${editingUpdate.versionLabel}` : 'Compose New Release Update'}
            </h4>
            <p className="text-xs text-[#6e6e73] mt-0.5">
              Publish directly to the global OVELIS Inbox or save a draft for review.
            </p>
          </div>
          {editingUpdate && (
            <button type="button" onClick={resetForm} className={SECONDARY_BUTTON_CLASS}>
              <Plus className="w-3.5 h-3.5" />
              <span>New Release</span>
            </button>
          )}
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-[#fef2f2] border border-[#c92a2a]/20 text-xs font-medium text-[#991b1b]">
            {error}
          </div>
        )}

        {feedback && (
          <div className="p-3 rounded-xl bg-[#eefbf3] dark:bg-[#1f7a4c]/15 border border-[#1f7a4c]/25 text-xs font-medium text-[#1f7a4c] dark:text-[#6ee7b7] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-3">
            <label htmlFor={`${formId}-version`} className={LABEL_CLASS}>
              Version ({versionBadgeText})
            </label>
            <input
              id={`${formId}-version`}
              type="number"
              min={1}
              step={1}
              required
              value={versionInput}
              onChange={(e) => setVersionInput(e.target.value)}
              className={MONO_INPUT_CLASS}
            />
          </div>

          <div className="sm:col-span-4">
            <label htmlFor={`${formId}-type`} className={LABEL_CLASS}>
              Update Type
            </label>
            <select
              id={`${formId}-type`}
              value={updateType}
              onChange={(e) => setUpdateType(e.target.value as AppUpdateType)}
              className={SELECT_CLASS}
            >
              {APP_UPDATE_TYPES.map(typeOpt => (
                <option key={typeOpt} value={typeOpt}>
                  {typeOpt}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-5">
            <label htmlFor={`${formId}-title`} className={LABEL_CLASS}>
              Title *
            </label>
            <input
              id={`${formId}-title`}
              type="text"
              required
              maxLength={160}
              placeholder="e.g. New Debt Management"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <div>
          <label htmlFor={`${formId}-desc`} className={LABEL_CLASS}>
            Summary Description *
          </label>
          <textarea
            id={`${formId}-desc`}
            rows={3}
            required
            maxLength={2500}
            placeholder="Describe what changed for users cleanly and clearly..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={TEXTAREA_CLASS}
          />
        </div>

        <div>
          <label htmlFor={`${formId}-details`} className={LABEL_CLASS}>
            Optional Changelog Details
          </label>
          <textarea
            id={`${formId}-details`}
            rows={3}
            maxLength={8000}
            placeholder="Bullet points or release notes shown when expanded (optional)..."
            value={changelogDetails}
            onChange={(e) => setChangelogDetails(e.target.value)}
            className={TEXTAREA_CLASS}
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-black/[0.06]">
          <button
            type="button"
            disabled={Boolean(submittingMode)}
            onClick={() => void handleSave('draft')}
            className={SECONDARY_BUTTON_CLASS}
          >
            {submittingMode === 'draft' ? 'Saving Draft…' : 'Save Draft'}
          </button>
          <button
            type="submit"
            disabled={Boolean(submittingMode)}
            className={ACCENT_BUTTON_CLASS}
          >
            <Send className="w-3.5 h-3.5" />
            <span>
              {submittingMode === 'published'
                ? 'Publishing…'
                : editingUpdate?.status === 'published'
                  ? 'Save Published Update'
                  : 'Publish Update'}
            </span>
          </button>
        </div>
      </form>

      {/* Manage All Drafts / Published / Archived Releases */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-[#6e6e73] tracking-[0.02em] uppercase">
            All Releases ({updates.length})
          </h4>
        </div>

        {updates.length === 0 ? (
          <div className="p-6 rounded-2xl border border-black/[0.06] text-center text-xs text-[#6e6e73]">
            No updates created yet. Publish your first V1 release above.
          </div>
        ) : (
          <div className="rounded-2xl border border-black/[0.08] bg-white divide-y divide-black/[0.06] overflow-hidden">
            {updates.map(item => {
              const stamp = formatAppUpdateTimestamp(item.publishedAt || item.createdAt);
              const statusLabel =
                item.status === 'published'
                  ? 'Published'
                  : item.status === 'archived'
                    ? 'Archived'
                    : 'Draft';

              return (
                <div
                  key={item.id}
                  className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="text-[14px] font-semibold text-[#1d1d1f] break-words">
                      <span className="font-mono tabular-nums text-[#0071e3] dark:text-[#2997ff] mr-1.5">
                        {item.versionLabel}
                      </span>
                      <span className="text-[#86868b] mr-1.5">—</span>
                      <span>{item.title}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#6e6e73]">
                      <span
                        className={`font-medium ${
                          item.status === 'published'
                            ? 'text-[#1f7a4c] dark:text-[#6ee7b7]'
                            : item.status === 'archived'
                              ? 'text-[#86868b]'
                              : 'text-[#a16207] dark:text-[#fbbf24]'
                        }`}
                      >
                        {statusLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{item.updateType}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{stamp.combinedLabel}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => startEdit(item)}
                      className={SECONDARY_BUTTON_CLASS}
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    {item.status !== 'published' && (
                      <button
                        type="button"
                        onClick={() => void handleQuickStatus(item, 'published')}
                        className={PRIMARY_BUTTON_CLASS}
                      >
                        Publish
                      </button>
                    )}
                    {item.status !== 'archived' && (
                      <button
                        type="button"
                        onClick={() => void handleQuickStatus(item, 'archived')}
                        className={SECONDARY_BUTTON_CLASS}
                        aria-label={`Archive ${item.versionLabel}`}
                      >
                        <Archive className="w-3.5 h-3.5" />
                        <span>Archive</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
