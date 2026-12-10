import { isSupabaseConfigured, supabase } from './supabase';
import {
  APP_UPDATE_TYPES,
  AppUpdate,
  AppUpdateStatus,
  AppUpdateType,
  SaveAppUpdateInput
} from '../types';
import { sanitizeDatabaseErrorMessage } from '../utils/authValidation';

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

function getLocalUpdatesStore(): AppUpdate[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_UPDATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalUpdatesStore(updates: AppUpdate[]) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_UPDATES_KEY, JSON.stringify(updates));
  } catch {
    // Ignore storage write errors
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

function mapAppUpdateRpcError(error: unknown, fallback: string): string {
  const raw = String((error as { message?: string })?.message || error || '');
  if (/Version V\d+ already exists/i.test(raw)) {
    return raw;
  }
  if (/Unauthorized: only authorized publishers/i.test(raw)) {
    return 'Only authorized publishers can manage app updates.';
  }
  if (/Update (title|description)|Version number|Invalid update/i.test(raw)) {
    return raw;
  }
  if (isSchemaMissingError(error)) {
    return 'App Updates database migration has not been applied yet.';
  }
  return sanitizeDatabaseErrorMessage(error, fallback);
}

class AppUpdatesService {
  async fetchInboxState(userId: string): Promise<{
    updates: AppUpdate[];
    isPublisher: boolean;
    schemaUnavailable?: boolean;
  }> {
    if (!userId) {
      return { updates: [], isPublisher: false };
    }

    if (!isSupabaseConfigured) {
      const readIds = getLocalReadIds(userId);
      const updates = sortAppUpdatesNewestFirst(
        getLocalUpdatesStore().map(u => ({ ...u, isRead: readIds.has(u.id) }))
      );
      return { updates, isPublisher: false };
    }

    const [publisherRes, updatesRes, readsRes] = await Promise.all([
      supabase.rpc('xos_get_app_updates_publisher_status'),
      supabase
        .from('app_updates')
        .select('id, version_number, version_label, title, description, update_type, changelog_details, status, published_at, created_at, updated_at')
        .order('published_at', { ascending: false, nullsFirst: false })
        .order('version_number', { ascending: false }),
      supabase
        .from('app_update_reads')
        .select('update_id')
        .eq('user_id', userId)
    ]);

    if (updatesRes.error) {
      if (isSchemaMissingError(updatesRes.error)) {
        return { updates: [], isPublisher: false, schemaUnavailable: true };
      }
      throw new Error(mapAppUpdateRpcError(updatesRes.error, 'Could not load app updates.'));
    }

    const isPublisher = !publisherRes.error && Boolean(publisherRes.data);
    const readIds = new Set<string>(
      (readsRes.data || []).map((row: { update_id: string }) => row.update_id)
    );

    const mapped = sortAppUpdatesNewestFirst(
      ((updatesRes.data || []) as DbAppUpdateRow[]).map(row => mapDbRowToAppUpdate(row, readIds))
    );

    return {
      updates: isPublisher ? mapped : mapped.filter(item => item.status === 'published'),
      isPublisher
    };
  }

  async markAsRead(userId: string, updateId: string): Promise<void> {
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
      throw new Error(mapAppUpdateRpcError(error, 'Could not mark update as read.'));
    }
  }

  async markAllAsRead(userId: string): Promise<void> {
    if (!userId) return;

    if (!isSupabaseConfigured) {
      const readIds = getLocalReadIds(userId);
      getLocalUpdatesStore()
        .filter(u => u.status === 'published')
        .forEach(u => readIds.add(u.id));
      saveLocalReadIds(userId, readIds);
      return;
    }

    const { error } = await supabase.rpc('xos_mark_all_app_updates_read');
    if (error && !isSchemaMissingError(error)) {
      throw new Error(mapAppUpdateRpcError(error, 'Could not mark all updates as read.'));
    }
  }

  async saveUpdate(userId: string, input: SaveAppUpdateInput): Promise<AppUpdate> {
    if (!userId) {
      throw new Error('Authentication required.');
    }

    if (!isSupabaseConfigured) {
      const existingList = getLocalUpdatesStore();
      const nowIso = new Date().toISOString();
      const nextVersion =
        input.versionNumber ??
        (input.id
          ? existingList.find(item => item.id === input.id)?.versionNumber
          : undefined) ??
        getSuggestedNextVersionNumber(existingList);

      if (existingList.some(item => item.versionNumber === nextVersion && item.id !== input.id)) {
        throw new Error(`Version V${nextVersion} already exists. Choose a unique version number.`);
      }

      if (input.id) {
        const updatedList = existingList.map(item =>
          item.id === input.id
            ? {
                ...item,
                versionNumber: nextVersion,
                versionLabel: `V${nextVersion}`,
                title: input.title.trim(),
                description: input.description.trim(),
                updateType: input.updateType,
                changelogDetails: input.changelogDetails?.trim() || undefined,
                status: input.status,
                publishedAt:
                  input.status === 'published' ? item.publishedAt || nowIso : item.publishedAt,
                updatedAt: nowIso
              }
            : item
        );
        saveLocalUpdatesStore(updatedList);
        const found = updatedList.find(item => item.id === input.id);
        if (!found) throw new Error('App update not found.');
        return found;
      }

      const created: AppUpdate = {
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `upd_${Date.now()}`,
        versionNumber: nextVersion,
        versionLabel: `V${nextVersion}`,
        title: input.title.trim(),
        description: input.description.trim(),
        updateType: input.updateType,
        changelogDetails: input.changelogDetails?.trim() || undefined,
        status: input.status,
        publishedAt: input.status === 'published' ? nowIso : undefined,
        createdAt: nowIso,
        updatedAt: nowIso,
        isRead: false
      };
      saveLocalUpdatesStore([created, ...existingList]);
      return created;
    }

    const { data, error } = await supabase.rpc('xos_save_app_update', {
      p_id: input.id || null,
      p_version_number: input.versionNumber ?? null,
      p_title: input.title.trim(),
      p_description: input.description.trim(),
      p_update_type: input.updateType,
      p_changelog_details: input.changelogDetails?.trim() || null,
      p_status: input.status
    });

    if (error || !data) {
      throw new Error(mapAppUpdateRpcError(error, 'Could not save app update.'));
    }

    const readIds = new Set<string>();
    return mapDbRowToAppUpdate(data as DbAppUpdateRow, readIds);
  }

  async setUpdateStatus(userId: string, updateId: string, status: AppUpdateStatus): Promise<AppUpdate> {
    if (!userId) {
      throw new Error('Authentication required.');
    }

    if (!isSupabaseConfigured) {
      const existingList = getLocalUpdatesStore();
      const nowIso = new Date().toISOString();
      const updatedList = existingList.map(item =>
        item.id === updateId
          ? {
              ...item,
              status,
              publishedAt: status === 'published' ? item.publishedAt || nowIso : item.publishedAt,
              updatedAt: nowIso
            }
          : item
      );
      saveLocalUpdatesStore(updatedList);
      const found = updatedList.find(item => item.id === updateId);
      if (!found) throw new Error('App update not found.');
      return found;
    }

    const { data, error } = await supabase.rpc('xos_set_app_update_status', {
      p_id: updateId,
      p_status: status
    });

    if (error || !data) {
      throw new Error(mapAppUpdateRpcError(error, 'Could not update announcement status.'));
    }

    return mapDbRowToAppUpdate(data as DbAppUpdateRow, new Set<string>());
  }
}

export const appUpdatesService = new AppUpdatesService();
