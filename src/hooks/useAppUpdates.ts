import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppUpdate, AppUpdateStatus, SaveAppUpdateInput } from '../types';
import {
  appUpdatesService,
  countUnreadPublishedUpdates,
  sortAppUpdatesNewestFirst
} from '../services/appUpdatesService';

export function useAppUpdates(userId: string | null | undefined) {
  const [updates, setUpdates] = useState<AppUpdate[]>([]);
  const [isPublisher, setIsPublisher] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!userId) {
      setUpdates([]);
      setIsPublisher(false);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const result = await appUpdatesService.fetchInboxState(userId);
      setUpdates(sortAppUpdatesNewestFirst(result.updates));
      setIsPublisher(result.isPublisher);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Could not load app updates.';
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const unreadCount = useMemo(
    () => countUnreadPublishedUpdates(updates),
    [updates]
  );

  const markAsRead = useCallback(async (updateId: string) => {
    if (!userId || !updateId) return;
    setUpdates(prev =>
      prev.map(item => (item.id === updateId ? { ...item, isRead: true } : item))
    );
    try {
      await appUpdatesService.markAsRead(userId, updateId);
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.warn('Could not persist app update read state:', err);
      }
    }
  }, [userId]);

  const markAllAsRead = useCallback(async () => {
    if (!userId) return;
    setUpdates(prev =>
      prev.map(item => (item.status === 'published' ? { ...item, isRead: true } : item))
    );
    try {
      await appUpdatesService.markAllAsRead(userId);
    } catch (err) {
      if (import.meta.env?.DEV) {
        console.warn('Could not mark all updates read:', err);
      }
    }
  }, [userId]);

  const saveUpdate = useCallback(async (input: SaveAppUpdateInput) => {
    if (!userId) {
      throw new Error('Authentication required.');
    }
    const saved = await appUpdatesService.saveUpdate(userId, input);
    await refresh();
    return saved;
  }, [userId, refresh]);

  const setUpdateStatus = useCallback(async (updateId: string, status: AppUpdateStatus) => {
    if (!userId) {
      throw new Error('Authentication required.');
    }
    const updated = await appUpdatesService.setUpdateStatus(userId, updateId, status);
    await refresh();
    return updated;
  }, [userId, refresh]);

  return {
    updates,
    unreadCount,
    isPublisher,
    isLoading,
    error,
    refresh,
    markAsRead,
    markAllAsRead,
    saveUpdate,
    setUpdateStatus
  };
}
