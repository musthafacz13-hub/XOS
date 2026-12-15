import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppUpdate } from '../types';
import {
  appUpdatesService,
  hasUnreadPublishedUpdates,
  sortAppUpdatesNewestFirst
} from '../services/appUpdatesService';
import { connectivityManager } from '../services/connectivityManager';

export function useAppUpdates(userId: string | null | undefined) {
  const [updates, setUpdates] = useState<AppUpdate[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeUserIdRef = useRef<string | null | undefined>(userId);

  useEffect(() => {
    activeUserIdRef.current = userId;
    setUpdates([]);
    setError(null);
  }, [userId]);

  const refresh = useCallback(async () => {
    const targetUserId = userId;
    if (!targetUserId) {
      setUpdates([]);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const result = await appUpdatesService.fetchPublishedUpdates(targetUserId);
      if (activeUserIdRef.current !== targetUserId) return;
      setUpdates(sortAppUpdatesNewestFirst(result.updates));
    } catch (err: unknown) {
      if (activeUserIdRef.current !== targetUserId) return;
      const message = err instanceof Error ? err.message : 'Could not load app updates.';
      setError(message);
    } finally {
      if (activeUserIdRef.current === targetUserId) {
        setIsLoading(false);
      }
    }
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!userId) return;
    let wasOffline = connectivityManager.isOffline();
    return connectivityManager.subscribe(snap => {
      if (wasOffline && snap.isOnline) {
        void refresh();
      }
      wasOffline = snap.isOffline;
    });
  }, [userId, refresh]);

  const hasUnread = useMemo(
    () => hasUnreadPublishedUpdates(updates),
    [updates]
  );

  const markAsRead = useCallback(async (updateId: string) => {
    const targetUserId = userId;
    if (!targetUserId || !updateId || connectivityManager.isOffline()) return;

    let didUpdate = false;
    setUpdates(prev =>
      prev.map(item => {
        if (item.id === updateId && !item.isRead) {
          didUpdate = true;
          return { ...item, isRead: true };
        }
        return item;
      })
    );

    if (!didUpdate) return;

    try {
      await appUpdatesService.markAsRead(targetUserId, updateId);
    } catch (err) {
      if (activeUserIdRef.current === targetUserId) {
        setUpdates(prev =>
          prev.map(item => (item.id === updateId ? { ...item, isRead: false } : item))
        );
        setError(err instanceof Error ? err.message : 'Could not update read status.');
      }
      if (import.meta.env?.DEV) {
        console.warn('Could not persist app update read state:', err);
      }
    }
  }, [userId]);

  const markAllAsRead = useCallback(async () => {
    const targetUserId = userId;
    if (!targetUserId || connectivityManager.isOffline()) return;

    const unreadIds = new Set<string>();
    setUpdates(prev =>
      prev.map(item => {
        if (item.status === 'published' && !item.isRead) {
          unreadIds.add(item.id);
          return { ...item, isRead: true };
        }
        return item;
      })
    );

    if (unreadIds.size === 0) return;

    try {
      await appUpdatesService.markAllAsRead(targetUserId);
    } catch (err) {
      if (activeUserIdRef.current === targetUserId) {
        setUpdates(prev =>
          prev.map(item => (unreadIds.has(item.id) ? { ...item, isRead: false } : item))
        );
        setError(err instanceof Error ? err.message : 'Could not mark announcements as read.');
      }
      if (import.meta.env?.DEV) {
        console.warn('Could not mark all updates read:', err);
      }
    }
  }, [userId]);

  return {
    updates,
    hasUnread,
    isLoading,
    error,
    refresh,
    markAsRead,
    markAllAsRead
  };
}
