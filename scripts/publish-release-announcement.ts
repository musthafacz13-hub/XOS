import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import {
  assertCanPublishRelease,
  computeNextReleaseVersionNumber,
  ReleaseAnnouncementManifest,
  validateReleaseAnnouncementManifest
} from './releaseAnnouncements';

const MANIFEST_PATH = path.resolve(process.cwd(), 'releases/announcements.json');

function loadManifest(): ReleaseAnnouncementManifest {
  const raw = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const parsed = JSON.parse(raw) as ReleaseAnnouncementManifest;
  validateReleaseAnnouncementManifest(parsed);
  return parsed;
}

function saveManifest(manifest: ReleaseAnnouncementManifest): void {
  validateReleaseAnnouncementManifest(manifest);
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

function getArgValue(flag: string): string | undefined {
  const prefix = `${flag}=`;
  const match = process.argv.find(arg => arg.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function run(): Promise<void> {
  const manifest = loadManifest();
  const isValidateOnly = hasFlag('--validate') || (!hasFlag('--publish') && !hasFlag('--dry-run'));
  const isDryRun = hasFlag('--dry-run');
  const isPublish = hasFlag('--publish');
  const verifiedDeployment = hasFlag('--verified-deployment');
  const releaseKey = getArgValue('--release-key');

  if (isValidateOnly) {
    const nextVersion = computeNextReleaseVersionNumber(manifest);
    process.stdout.write(
      `Validated ${manifest.announcements.length} release announcement(s). Next manifest version: V${nextVersion}.\n`
    );
    return;
  }

  const targetEntry = releaseKey
    ? manifest.announcements.find(item => item.releaseKey === releaseKey)
    : manifest.announcements.find(item => item.status === 'draft');

  if (!targetEntry) {
    throw new Error(
      releaseKey
        ? `No release announcement found with releaseKey "${releaseKey}".`
        : 'No draft release announcement found to process.'
    );
  }

  if (isDryRun) {
    const suggested = computeNextReleaseVersionNumber(manifest);
    process.stdout.write(
      `Dry run for "${targetEntry.releaseKey}" (${targetEntry.updateType}): "${targetEntry.title}" [status=${targetEntry.status}, nextVersion=V${targetEntry.versionNumber ?? suggested}].\n`
    );
    return;
  }

  if (isPublish) {
    if (!verifiedDeployment) {
      throw new Error(
        'Cannot publish announcement without --verified-deployment. Announcement remains in draft status.'
      );
    }

    const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
    const publisherToken = process.env.OVELIS_PUBLISHER_ACCESS_TOKEN || '';
    const publisherEmail = process.env.OVELIS_PUBLISHER_EMAIL || '';
    const publisherPassword = process.env.OVELIS_PUBLISHER_PASSWORD || '';

    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error(
        'Pending publish: SUPABASE_URL and SUPABASE_ANON_KEY are not configured in this environment. Announcement kept as draft.'
      );
    }

    if (!publisherToken && !(publisherEmail && publisherPassword)) {
      throw new Error(
        'Pending publish: authorized server-side publisher credentials are not available. Announcement kept as draft.'
      );
    }

    const client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      ...(publisherToken
        ? { global: { headers: { Authorization: `Bearer ${publisherToken}` } } }
        : {})
    });

    if (!publisherToken) {
      const { error: signInError } = await client.auth.signInWithPassword({
        email: publisherEmail,
        password: publisherPassword
      });
      if (signInError) {
        throw new Error(`Publisher authentication failed: ${signInError.message}`);
      }
    }

    const { data: publisherStatus, error: statusError } = await client.rpc(
      'xos_get_app_updates_publisher_status'
    );
    if (statusError) {
      throw new Error(`Failed to verify publisher authorization: ${statusError.message}`);
    }

    const { data: existingRows, error: listError } = await client
      .from('app_updates')
      .select('version_number');
    if (listError) {
      throw new Error(`Failed to inspect existing app_updates versions: ${listError.message}`);
    }

    const remoteVersions = (existingRows || [])
      .map(row => Number((row as { version_number: unknown }).version_number))
      .filter(n => Number.isInteger(n) && n >= 1);

    const { nextVersionNumber } = assertCanPublishRelease(targetEntry, {
      verifiedDeployment,
      isAuthorizedPublisher: Boolean(publisherStatus),
      remoteExistingVersions: remoteVersions
    });

    const { data: savedRow, error: saveError } = await client.rpc('xos_save_app_update', {
      p_id: null,
      p_version_number: nextVersionNumber,
      p_title: targetEntry.title.trim(),
      p_description: targetEntry.description.trim(),
      p_update_type: targetEntry.updateType,
      p_changelog_details: targetEntry.changelogDetails?.trim() || null,
      p_status: 'published'
    });

    if (saveError || !savedRow) {
      throw new Error(`Failed to publish announcement via xos_save_app_update: ${saveError?.message || 'Unknown error'}`);
    }

    const confirmed = savedRow as { version_number: number; published_at: string | null };
    targetEntry.versionNumber = Number(confirmed.version_number);
    targetEntry.status = 'published';
    targetEntry.publishedAt = confirmed.published_at || new Date().toISOString();
    saveManifest(manifest);

    process.stdout.write(
      `Published official announcement V${targetEntry.versionNumber} ("${targetEntry.title}") at ${targetEntry.publishedAt}.\n`
    );
  }
}

run().catch(err => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
