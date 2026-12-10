import { APP_UPDATE_TYPES, AppUpdateStatus, AppUpdateType } from '../src/types/updates';

export interface ReleaseAnnouncementRecord {
  releaseKey: string;
  versionNumber: number | null;
  title: string;
  description: string;
  updateType: AppUpdateType;
  changelogDetails?: string | null;
  status: AppUpdateStatus;
  preparedAt: string;
  publishedAt?: string | null;
}

export interface ReleaseAnnouncementManifest {
  schemaVersion: number;
  announcements: ReleaseAnnouncementRecord[];
}

export function isValidReleaseKey(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{2,79}$/.test(value);
}

export function validateReleaseAnnouncementManifest(manifest: ReleaseAnnouncementManifest): void {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.announcements)) {
    throw new Error('Release announcement manifest must have schemaVersion: 1 and an announcements array.');
  }

  const seenKeys = new Set<string>();
  const seenVersions = new Set<number>();

  for (const item of manifest.announcements) {
    if (!item || typeof item !== 'object') {
      throw new Error('Each release announcement entry must be an object.');
    }

    if (!isValidReleaseKey(item.releaseKey)) {
      throw new Error(`Invalid releaseKey "${item.releaseKey}". Use lowercase alphanumeric characters and hyphens.`);
    }

    if (seenKeys.has(item.releaseKey)) {
      throw new Error(`Duplicate releaseKey "${item.releaseKey}" in announcements manifest.`);
    }
    seenKeys.add(item.releaseKey);

    if (item.versionNumber !== null && item.versionNumber !== undefined) {
      if (!Number.isInteger(item.versionNumber) || item.versionNumber < 1) {
        throw new Error(`Invalid versionNumber for "${item.releaseKey}": must be a positive integer or null.`);
      }
      if (seenVersions.has(item.versionNumber)) {
        throw new Error(`Duplicate versionNumber V${item.versionNumber} in announcements manifest.`);
      }
      seenVersions.add(item.versionNumber);
    }

    const title = (item.title || '').trim();
    if (title.length < 1 || title.length > 160) {
      throw new Error(`Title for "${item.releaseKey}" must be between 1 and 160 characters.`);
    }

    const description = (item.description || '').trim();
    if (description.length < 1 || description.length > 2500) {
      throw new Error(`Description for "${item.releaseKey}" must be between 1 and 2500 characters.`);
    }

    if (!(APP_UPDATE_TYPES as readonly string[]).includes(item.updateType)) {
      throw new Error(`Invalid updateType "${item.updateType}" for "${item.releaseKey}".`);
    }

    if (item.changelogDetails && item.changelogDetails.trim().length > 8000) {
      throw new Error(`changelogDetails for "${item.releaseKey}" cannot exceed 8000 characters.`);
    }

    if (item.status !== 'draft' && item.status !== 'published' && item.status !== 'archived') {
      throw new Error(`Invalid status "${item.status}" for "${item.releaseKey}".`);
    }

    if (item.status === 'published' && (!item.versionNumber || !item.publishedAt)) {
      throw new Error(
        `Published release "${item.releaseKey}" must record its confirmed versionNumber and publishedAt timestamp.`
      );
    }
  }
}

export function computeNextReleaseVersionNumber(
  manifest: ReleaseAnnouncementManifest,
  remoteExistingVersions: readonly number[] = []
): number {
  let maxVersion = 0;

  for (const item of manifest.announcements) {
    if (typeof item.versionNumber === 'number' && Number.isInteger(item.versionNumber)) {
      maxVersion = Math.max(maxVersion, item.versionNumber);
    }
  }

  for (const version of remoteExistingVersions) {
    if (typeof version === 'number' && Number.isInteger(version)) {
      maxVersion = Math.max(maxVersion, version);
    }
  }

  return maxVersion + 1;
}

export function assertCanPublishRelease(
  entry: ReleaseAnnouncementRecord,
  options: {
    verifiedDeployment: boolean;
    isAuthorizedPublisher: boolean;
    remoteExistingVersions: readonly number[];
  }
): { nextVersionNumber: number } {
  if (!options.verifiedDeployment) {
    throw new Error('Refusing to publish: deployment verification (--verified-deployment) is required.');
  }

  if (!options.isAuthorizedPublisher) {
    throw new Error('Refusing to publish: caller is not an authorized server-side OVELIS publisher.');
  }

  if (entry.status === 'published' && entry.versionNumber) {
    throw new Error(`Release "${entry.releaseKey}" is already published as V${entry.versionNumber}.`);
  }

  const candidateVersion = entry.versionNumber;
  if (candidateVersion !== null && candidateVersion !== undefined) {
    if (options.remoteExistingVersions.includes(candidateVersion)) {
      throw new Error(`Version V${candidateVersion} already exists in app_updates. Refusing to overwrite.`);
    }
    return { nextVersionNumber: candidateVersion };
  }

  const maxRemote = options.remoteExistingVersions.reduce(
    (max, v) => (Number.isInteger(v) && v > max ? v : max),
    0
  );
  return { nextVersionNumber: maxRemote + 1 };
}
