export type AppUpdateType =
  | 'Feature Added'
  | 'Feature Improved'
  | 'Bug Fixed'
  | 'Feature Removed'
  | 'Security Update';

export const APP_UPDATE_TYPES: readonly AppUpdateType[] = [
  'Feature Added',
  'Feature Improved',
  'Bug Fixed',
  'Feature Removed',
  'Security Update'
] as const;

export type AppUpdateStatus = 'draft' | 'published' | 'archived';

export interface AppUpdate {
  id: string;
  versionNumber: number;
  versionLabel: string;
  title: string;
  description: string;
  updateType: AppUpdateType;
  changelogDetails?: string;
  status: AppUpdateStatus;
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
  isRead: boolean;
}

export interface SaveAppUpdateInput {
  id?: string;
  versionNumber?: number;
  title: string;
  description: string;
  updateType: AppUpdateType;
  changelogDetails?: string;
  status: AppUpdateStatus;
}

export interface AppUpdatesSnapshot {
  updates: AppUpdate[];
  unreadCount: number;
  isPublisher: boolean;
  isLoading: boolean;
  error: string | null;
}
