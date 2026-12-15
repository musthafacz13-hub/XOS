import { isSupabaseConfigured, supabase } from './supabase';
import {
  APP_UPDATE_TYPES,
  AppUpdate,
  AppUpdateStatus,
  AppUpdateType
} from '../types';
import { sanitizeDatabaseErrorMessage } from '../utils/authValidation';
import {
  connectivityManager,
  isLikelyNetworkFailureError,
  OfflineUncachedError
} from './connectivityManager';
import { offlineCache } from './offlineCache';

interface DbAppUpdateRow {
  id: string;
  version_number: number;
  version_label: string;
  title: string;
  description: string;
  update_type: string;
  changelog_details: string | null;
  status: string;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

const LOCAL_UPDATES_KEY = 'ovelis_local_app_updates_v1';
const LOCAL_READS_KEY_PREFIX = 'ovelis_local_app_update_reads_v1_';

function isValidUpdateType(value: string): value is AppUpdateType {
  return (APP_UPDATE_TYPES as readonly string[]).includes(value);
}

function isValidUpdateStatus(value: string): value is AppUpdateStatus {
  return value === 'draft' || value === 'published' || value === 'archived';
}

function mapDbRowToAppUpdate(row: DbAppUpdateRow, readIds: Set<string>): AppUpdate {
  const versionNumber = Number(row.version_number) || 1;
  return {
    id: row.id,
    versionNumber,
    versionLabel: row.version_label || `V${versionNumber}`,
    title: row.title,
    description: row.description,
    updateType: isValidUpdateType(row.update_type) ? row.update_type : 'Feature Improved',
    changelogDetails: row.changelog_details || undefined,
    status: isValidUpdateStatus(row.status) ? row.status : 'draft',
    publishedAt: row.published_at || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isRead: readIds.has(row.id)
  };
}

export function sortAppUpdatesNewestFirst(updates: AppUpdate[]): AppUpdate[] {
  return [...updates].sort((a, b) => {
    const aTime = Date.parse(a.publishedAt || a.createdAt || '') || 0;
    const bTime = Date.parse(b.publishedAt || b.createdAt || '') || 0;
    if (bTime !== aTime) return bTime - aTime;
    if (b.versionNumber !== a.versionNumber) return b.versionNumber - a.versionNumber;
    return (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0);
  });
}

export function countUnreadPublishedUpdates(updates: AppUpdate[]): number {
  return updates.filter(u => u.status === 'published' && !u.isRead).length;
}

export function hasUnreadPublishedUpdates(updates: AppUpdate[]): boolean {
  return updates.some(u => u.status === 'published' && !u.isRead);
}

export function getSuggestedNextVersionNumber(updates: AppUpdate[]): number {
  const maxVersion = updates.reduce((max, item) => Math.max(max, item.versionNumber || 0), 0);
  return maxVersion + 1;
}

export function formatAppUpdateTimestamp(isoTimestamp?: string): {
  dateLabel: string;
  timeLabel: string;
  combinedLabel: string;
} {
  if (!isoTimestamp) {
    return {
      dateLabel: 'Unpublished',
      timeLabel: '',
      combinedLabel: 'Unpublished'
    };
  }
  const parsed = new Date(isoTimestamp);
  if (isNaN(parsed.getTime())) {
    return {
      dateLabel: isoTimestamp,
      timeLabel: '',
      combinedLabel: isoTimestamp
    };
  }
  const dateLabel = parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
  const timeLabel = parsed.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit'
  });
  return {
    dateLabel,
    timeLabel,
    combinedLabel: `${dateLabel} · ${timeLabel}`
  };
}

function getLocalPublishedUpdates(): AppUpdate[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_UPDATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is AppUpdate => Boolean(item && item.status === 'published'));
  } catch {
    return [];
  }
}

function getLocalReadIds(userId: string): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(`${LOCAL_READS_KEY_PREFIX}${userId}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function saveLocalReadIds(userId: string, readIds: Set<string>) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${LOCAL_READS_KEY_PREFIX}${userId}`, JSON.stringify([...readIds]));
  } catch {
    // Ignore storage write errors
  }
}

function isSchemaMissingError(error: unknown): boolean {
  const msg = String((error as { message?: string })?.message || error || '');
  return /relation .*app_updates.* does not exist|could not find the function public\.xos_.*app_update/i.test(msg);
}

class AppUpdatesService {
  /**
   * Fetches ONLY published official announcements and read receipts for the authenticated user.
   * Normal client sessions never fetch drafts/archived updates and never publish announcements.
   */
  async fetchPublishedUpdates(userId: string): Promise<{
    updates: AppUpdate[];
    schemaUnavailable?: boolean;
  }> {
    if (!userId) {
      return { updates: [] };
    }

    if (!isSupabaseConfigured) {
      const readIds = getLocalReadIds(userId);
      const updates = sortAppUpdatesNewestFirst(
        getLocalPublishedUpdates().map(u => ({ ...u, isRead: readIds.has(u.id) }))
      );
      return { updates };
    }

    if (connectivityManager.isOffline()) {
      const cached = await offlineCache.loadAppUpdates(userId);
      if (cached) {
        return { updates: sortAppUpdatesNewestFirst(cached.items) };
      }
      throw new OfflineUncachedError('Announcements have not been synced for offline viewing yet.');
    }

    const [updatesRes, readsRes] = await Promise.all([
      supabase
        .from('app_updates')
        .select('id, version_number, version_label, title, description, update_type, changelog_details, status, published_at, created_at, updated_at')
        .eq('status', 'published')
        .order('published_at', { ascending: false, nullsFirst: false })
        .order('version_number', { ascending: false }),
      supabase
        .from('app_update_reads')
        .select('update_id')
        .eq('user_id', userId)
    ]);

    if (updatesRes.error) {
      if (isSchemaMissingError(updatesRes.error)) {
        return { updates: [], schemaUnavailable: true };
      }
      if (isLikelyNetworkFailureError(updatesRes.error)) {
        connectivityManager.reportNetworkFailure();
        const cached = await offlineCache.loadAppUpdates(userId);
        if (cached) {
          return { updates: sortAppUpdatesNewestFirst(cached.items) };
        }
      }
      throw new Error(sanitizeDatabaseErrorMessage(updatesRes.error, 'Could not load app updates.'));
    }

    if (readsRes.error && !isSchemaMissingError(readsRes.error)) {
      if (isLikelyNetworkFailureError(readsRes.error)) {
        connectivityManager.reportNetworkFailure();
        const cached = await offlineCache.loadAppUpdates(userId);
        if (cached) {
          return { updates: sortAppUpdatesNewestFirst(cached.items) };
        }
      }
      throw new Error(sanitizeDatabaseErrorMessage(readsRes.error, 'Could not load read status.'));
    }

    connectivityManager.reportNetworkSuccess();

    const readIds = new Set<string>(
      (readsRes.data || []).map((row: { update_id: string }) => row.update_id)
    );

    const mapped = sortAppUpdatesNewestFirst(
      ((updatesRes.data || []) as DbAppUpdateRow[])
        .map(row => mapDbRowToAppUpdate(row, readIds))
        .filter(item => item.status === 'published')
    );

    void offlineCache.saveAppUpdates(userId, mapped);
    return { updates: mapped };
  }

  async markAsRead(userId: string, updateId: string): Promise<void> {
    connectivityManager.assertOnlineForMutation();
    if (!userId || !updateId) return;

    if (!isSupabaseConfigured) {
      const readIds = getLocalReadIds(userId);
      readIds.add(updateId);
      saveLocalReadIds(userId, readIds);
      return;
    }

    const { error } = await supabase.rpc('xos_mark_app_update_read', {
      p_update_id: updateId
    });
    if (error && !isSchemaMissingError(error)) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not mark announcement as read.'));
    }
  }

  async markAllAsRead(userId: string): Promise<void> {
    connectivityManager.assertOnlineForMutation();
    if (!userId) return;

    if (!isSupabaseConfigured) {
      const readIds = getLocalReadIds(userId);
      getLocalPublishedUpdates().forEach(u => readIds.add(u.id));
      saveLocalReadIds(userId, readIds);
      return;
    }

    const { error } = await supabase.rpc('xos_mark_all_app_updates_read');
    if (error && !isSchemaMissingError(error)) {
      throw new Error(sanitizeDatabaseErrorMessage(error, 'Could not mark all announcements as read.'));
    }
  }
}

export const appUpdatesService = new AppUpdatesService();
