import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const PUBLISHER_ID = '11111111-1111-4111-8111-111111111111';
const REGULAR_USER_A = '22222222-2222-4222-8222-222222222222';
const REGULAR_USER_B = '33333333-3333-4333-8333-333333333333';
const JWT_PUBLISHER = '44444444-4444-4444-8444-444444444444';

async function bootstrapUpdatesPostgres(): Promise<PGlite> {
  const db = new PGlite();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

    CREATE TABLE IF NOT EXISTS auth.users (
      id UUID PRIMARY KEY,
      email TEXT,
      email_confirmed_at TIMESTAMPTZ DEFAULT NOW(),
      deleted_at TIMESTAMPTZ NULL,
      raw_app_meta_data JSONB DEFAULT '{}'::jsonb
    );

    CREATE OR REPLACE FUNCTION auth.uid()
    RETURNS UUID
    LANGUAGE sql
    STABLE
    AS $$
      SELECT NULLIF(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;

    CREATE OR REPLACE FUNCTION auth.jwt()
    RETURNS JSONB
    LANGUAGE sql
    STABLE
    AS $$
      SELECT COALESCE(
        NULLIF(pg_catalog.current_setting('request.jwt.claims', true), ''),
        '{}'
      )::jsonb;
    $$;

    INSERT INTO auth.users (id, email) VALUES
      ('${PUBLISHER_ID}', 'muhammedmusthafalinkdin@gmail.com'),
      ('${REGULAR_USER_A}', 'usera@ovelis.test'),
      ('${REGULAR_USER_B}', 'userb@ovelis.test'),
      ('${JWT_PUBLISHER}', 'jwtpublisher@ovelis.test');
  `);

  const migrationSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261210_app_updates_inbox.sql'),
    'utf8'
  );
  await db.exec(migrationSql);
  return db;
}

async function asRoleUser<T>(
  db: PGlite,
  role: 'anon' | 'authenticated',
  userId: string | null,
  claims: Record<string, unknown>,
  fn: () => Promise<T>
): Promise<T> {
  await db.exec('BEGIN');
  try {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId || '']);
    await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await db.exec(`SET LOCAL ROLE ${role}`);
    const result = await fn();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

test('App Updates Inbox & Publisher PostgreSQL RLS + RPC Security Suite', async (t) => {
  const db = await bootstrapUpdatesPostgres();

  await t.test('Seeded publisher and JWT-claim publisher verify server-side authorization; regular users return false', async () => {
    const ownerRes = await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query<{ ok: boolean }>('SELECT public.xos_get_app_updates_publisher_status() AS ok')
    );
    assert.strictEqual(ownerRes.rows[0]?.ok, true);

    const jwtRes = await asRoleUser(
      db,
      'authenticated',
      JWT_PUBLISHER,
      { app_metadata: { app_updates_role: 'publisher' } },
      () => db.query<{ ok: boolean }>('SELECT public.xos_get_app_updates_publisher_status() AS ok')
    );
    assert.strictEqual(jwtRes.rows[0]?.ok, true);

    const userARes = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ ok: boolean }>('SELECT public.xos_get_app_updates_publisher_status() AS ok')
    );
    assert.strictEqual(userARes.rows[0]?.ok, false);

    await assert.rejects(
      () =>
        asRoleUser(db, 'anon', null, {}, () =>
          db.query('SELECT public.xos_get_app_updates_publisher_status()')
        ),
      /permission denied/i
    );
  });

  await t.test('Publisher lifecycle: create draft V1, reject duplicate versions, publish V1 & V2, preserve published_at, archive safely', async () => {
    const draftV1 = await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query<{
        id: string;
        version_number: number;
        version_label: string;
        status: string;
        published_at: string | null;
      }>(
        `SELECT id, version_number, version_label, status, published_at
         FROM public.xos_save_app_update(NULL, NULL, 'Initial Inbox Release', 'Added centralized updates inbox.', 'Feature Added', '- Global header icon', 'draft')`
      )
    );
    assert.strictEqual(draftV1.rows[0]?.version_number, 1);
    assert.strictEqual(draftV1.rows[0]?.version_label, 'V1');
    assert.strictEqual(draftV1.rows[0]?.status, 'draft');
    assert.strictEqual(draftV1.rows[0]?.published_at, null);

    const v1Id = draftV1.rows[0]!.id;

    // Regular user CANNOT see draft V1
    const userDraftCheck = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query('SELECT id FROM public.app_updates WHERE id = $1', [v1Id])
    );
    assert.strictEqual(userDraftCheck.rows.length, 0);

    // Publish V1
    const publishedV1 = await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query<{ status: string; published_at: string | null }>(
        `SELECT status, published_at FROM public.xos_set_app_update_status($1, 'published')`,
        [v1Id]
      )
    );
    assert.strictEqual(publishedV1.rows[0]?.status, 'published');
    assert.ok(publishedV1.rows[0]?.published_at);
    const originalPublishedAt = publishedV1.rows[0]!.published_at;

    // Editing V1 keeps original published_at timestamp intact
    const editedV1 = await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query<{ title: string; published_at: string | null }>(
        `SELECT title, published_at
         FROM public.xos_save_app_update($1, 1, 'Initial Inbox Release Updated', 'Refined inbox description.', 'Feature Improved', NULL, 'published')`,
        [v1Id]
      )
    );
    assert.strictEqual(editedV1.rows[0]?.title, 'Initial Inbox Release Updated');
    assert.strictEqual(
      new Date(editedV1.rows[0]!.published_at!).toISOString(),
      new Date(originalPublishedAt!).toISOString()
    );

    // Duplicate version number V1 rejected
    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
          db.query(
            `SELECT * FROM public.xos_save_app_update(NULL, 1, 'Duplicate', 'Should fail.', 'Bug Fixed', NULL, 'published')`
          )
        ),
      /Version V1 already exists/i
    );

    // Auto-increment creates V2
    const v2 = await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query<{ id: string; version_number: number; version_label: string; status: string }>(
        `SELECT id, version_number, version_label, status
         FROM public.xos_save_app_update(NULL, NULL, 'New Debt Management', 'Split Cash Borrowed, Money Lent, and Item Debt.', 'Security Update', NULL, 'published')`
      )
    );
    assert.strictEqual(v2.rows[0]?.version_number, 2);
    assert.strictEqual(v2.rows[0]?.version_label, 'V2');
    assert.strictEqual(v2.rows[0]?.status, 'published');

    // Create draft V3 for visibility checks
    await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query(
        `SELECT * FROM public.xos_save_app_update(NULL, 3, 'Upcoming Draft', 'Hidden from normal users.', 'Feature Added', NULL, 'draft')`
      )
    );
  });

  await t.test('Regular users are strictly blocked from creating, editing, archiving, or viewing drafts/archived', async () => {
    // RPC write blocked
    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
          db.query(
            `SELECT * FROM public.xos_save_app_update(NULL, 99, 'Hijack', 'Unauthorized', 'Bug Fixed', NULL, 'published')`
          )
        ),
      /Unauthorized/i
    );

    // Direct INSERT/UPDATE/DELETE blocked by RLS
    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
          db.query(
            `INSERT INTO public.app_updates (version_number, title, description, update_type, status)
             VALUES (99, 'Direct Insert', 'Blocked', 'Bug Fixed', 'published')`
          )
        ),
      /row-level security/i
    );

    // Direct UPDATE and DELETE by regular user affect 0 rows under PostgreSQL RLS USING filtering
    const updateAttempt = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query(`UPDATE public.app_updates SET title = 'Hacked' WHERE version_number = 1`)
    );
    assert.strictEqual(updateAttempt.affectedRows ?? 0, 0);

    const deleteAttempt = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query(`DELETE FROM public.app_updates WHERE version_number = 1`)
    );
    assert.strictEqual(deleteAttempt.affectedRows ?? 0, 0);

    const verifyTitle = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ title: string }>(`SELECT title FROM public.app_updates WHERE version_number = 1`)
    );
    assert.strictEqual(verifyTitle.rows[0]?.title, 'Initial Inbox Release Updated');

    // Regular user cannot elevate themselves into app_update_publishers
    await assert.rejects(
      () =>
        asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
          db.query(
            `INSERT INTO public.app_update_publishers (user_id, email) VALUES ($1, 'usera@ovelis.test')`,
            [REGULAR_USER_A]
          )
        ),
      /permission denied/i
    );

    // Regular user only sees V2 and V1 (published), NOT V3 (draft), newest first
    const visibleToUserA = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ version_label: string }>(
        `SELECT version_label FROM public.app_updates ORDER BY published_at DESC NULLS LAST, version_number DESC`
      )
    );
    assert.deepStrictEqual(
      visibleToUserA.rows.map(r => r.version_label),
      ['V2', 'V1']
    );
  });

  await t.test('Per-user read/unread isolation across users & mark-all-as-read', async () => {
    const updatesRes = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ id: string; version_label: string }>(
        `SELECT id, version_label FROM public.app_updates ORDER BY version_number DESC`
      )
    );
    const v2Id = updatesRes.rows.find(r => r.version_label === 'V2')!.id;

    // User A marks V2 read
    const markRes = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ ok: boolean }>(`SELECT public.xos_mark_app_update_read($1) AS ok`, [v2Id])
    );
    assert.strictEqual(markRes.rows[0]?.ok, true);

    const userAReads = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ update_id: string }>(`SELECT update_id FROM public.app_update_reads`)
    );
    assert.deepStrictEqual(userAReads.rows.map(r => r.update_id), [v2Id]);

    // User B still has 0 reads
    const userBReadsBefore = await asRoleUser(db, 'authenticated', REGULAR_USER_B, {}, () =>
      db.query<{ update_id: string }>(`SELECT update_id FROM public.app_update_reads`)
    );
    assert.strictEqual(userBReadsBefore.rows.length, 0);

    // User B marks all published updates read -> marks 2 (V1 and V2, NOT draft V3)
    const markedCount = await asRoleUser(db, 'authenticated', REGULAR_USER_B, {}, () =>
      db.query<{ count: number }>(`SELECT public.xos_mark_all_app_updates_read() AS count`)
    );
    assert.strictEqual(markedCount.rows[0]?.count, 2);

    const userBReadsAfter = await asRoleUser(db, 'authenticated', REGULAR_USER_B, {}, () =>
      db.query<{ update_id: string }>(`SELECT update_id FROM public.app_update_reads`)
    );
    assert.strictEqual(userBReadsAfter.rows.length, 2);

    // User A still has 1 unread published update (V1) while User B has 0 unread
    const userAUnread = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ unread_count: string }>(
        `SELECT COUNT(*)::text AS unread_count
         FROM public.app_updates u
         LEFT JOIN public.app_update_reads r ON r.update_id = u.id
         WHERE u.status = 'published' AND r.update_id IS NULL`
      )
    );
    assert.strictEqual(Number(userAUnread.rows[0]?.unread_count), 1);

    const userBUnread = await asRoleUser(db, 'authenticated', REGULAR_USER_B, {}, () =>
      db.query<{ unread_count: string }>(
        `SELECT COUNT(*)::text AS unread_count
         FROM public.app_updates u
         LEFT JOIN public.app_update_reads r ON r.update_id = u.id
         WHERE u.status = 'published' AND r.update_id IS NULL`
      )
    );
    assert.strictEqual(Number(userBUnread.rows[0]?.unread_count), 0);

    // User A reads V1 -> unread dot clears immediately (0 unread)
    const v1Id = updatesRes.rows.find(r => r.version_label === 'V1')!.id;
    await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query(`SELECT public.xos_mark_app_update_read($1)`, [v1Id])
    );
    const userAUnreadAfter = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ unread_count: string }>(
        `SELECT COUNT(*)::text AS unread_count
         FROM public.app_updates u
         LEFT JOIN public.app_update_reads r ON r.update_id = u.id
         WHERE u.status = 'published' AND r.update_id IS NULL`
      )
    );
    assert.strictEqual(Number(userAUnreadAfter.rows[0]?.unread_count), 0);

    // Archiving V1 removes it from normal users' feed without touching V2
    await asRoleUser(db, 'authenticated', PUBLISHER_ID, {}, () =>
      db.query(`SELECT * FROM public.xos_set_app_update_status($1, 'archived')`, [v1Id])
    );
    const visibleAfterArchive = await asRoleUser(db, 'authenticated', REGULAR_USER_A, {}, () =>
      db.query<{ version_label: string }>(
        `SELECT version_label FROM public.app_updates ORDER BY version_number DESC`
      )
    );
    assert.deepStrictEqual(
      visibleAfterArchive.rows.map(r => r.version_label),
      ['V2']
    );
  });
});
