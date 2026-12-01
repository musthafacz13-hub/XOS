/**
 * OVELIS Admin Production Backend RBAC, Auth Admin API & Security Regression Suite
 * Covers all 8 required verification scenarios:
 *  1. Owner admin -> authorized (200)
 *  2. Normal authenticated user -> HTTP 403
 *  3. Unauthenticated user -> HTTP 401
 *  4. Expired / invalid session -> rejected (401)
 *  5. Forged or modified role claim -> rejected (403 / 401)
 *  6. Missing environment variables -> secure failure (503)
 *  7. Audit logging & Auth Admin API sync -> works securely
 *  8. Existing login flow & zero-secret-leak invariants -> unaffected
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  handleAdminAuditGetRequest,
  handleAdminAuditPostRequest,
  handleAdminSessionRequest,
  syncOwnerAdminViaAuthAdminApi,
  verifyAdminRequest
} from '../../api/_lib/adminAuth';
import {
  handleAdminDashboardRequest,
  handleAdminUsersRequest
} from '../../api/_lib/adminData';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Admin auth assertion failed: ${message}`);
  }
}

function collectFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

async function runAdminAuthTests() {
  console.log('--- Running OVELIS Backend RBAC & Super Admin Security Suite ---');

  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const testSupabaseUrl = 'https://example-project.supabase.co';
  const testAnonKey = 'anon-public-test-key';
  const testServerKey = 'server-secret-test-key';

  // Scenario 6: Missing environment variables -> secure failure (503)
  console.log('Test 1 (Scenario 6): Missing env vars fail closed with 503...');
  const unconfigured = await verifyAdminRequest('Bearer tok_123', {
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseServiceRoleKey: ''
  });
  const unconfiguredSync = await syncOwnerAdminViaAuthAdminApi({
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: ''
  });
  assert(
    !unconfigured.authorized &&
      unconfigured.status === 503 &&
      unconfigured.code === 'supabase_unconfigured' &&
      unconfiguredSync.status === 503 &&
      unconfiguredSync.body.code === 'service_role_unconfigured',
    'Missing Supabase server env vars fail closed with 503'
  );

  // Scenario 3: Unauthenticated user -> HTTP 401 across all admin endpoints
  console.log('Test 2 (Scenario 3): Unauthenticated requests return 401 across all admin APIs...');
  const unauthSession = await handleAdminSessionRequest(undefined, {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey
  });
  const unauthDash = await handleAdminDashboardRequest(30, undefined, {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey
  });
  const unauthUsers = await handleAdminUsersRequest({}, undefined, {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey
  });
  const unauthAuditGet = await handleAdminAuditGetRequest(undefined, {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey
  });
  const unauthAuditPost = await handleAdminAuditPostRequest(
    { action: 'test_action' },
    undefined,
    {
      supabaseUrl: testSupabaseUrl,
      supabaseAnonKey: testAnonKey
    }
  );
  assert(
    unauthSession.status === 401 &&
      unauthDash.status === 401 &&
      unauthUsers.status === 401 &&
      unauthAuditGet.status === 401 &&
      unauthAuditPost.status === 401,
    'All admin endpoints reject unauthenticated requests with 401'
  );

  // Scenario 4: Expired / invalid session -> rejected (401)
  console.log('Test 3 (Scenario 4): Expired or invalid JWT rejected with 401...');
  const invalidJwt = await handleAdminSessionRequest('Bearer expired_jwt_token', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () => new Response(JSON.stringify({ msg: 'JWT expired' }), { status: 401 })
  });
  const malformedBearer = await verifyAdminRequest('Bearer token with spaces\n', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey
  });
  assert(
    invalidJwt.status === 401 &&
      invalidJwt.body.authorized === false &&
      !malformedBearer.authorized &&
      malformedBearer.status === 401,
    'Expired or malformed Bearer tokens return 401'
  );

  // Scenario 2: Normal authenticated user -> HTTP 403
  console.log('Test 4 (Scenario 2): Normal authenticated user returns 403...');
  const normalUserDash = await handleAdminDashboardRequest(30, 'Bearer normal_user_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'user-normal-1',
          email: 'user@example.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          app_metadata: { role: 'user', provider: 'email' }
        }),
        { status: 200 }
      )
  });
  const normalUserUsers = await handleAdminUsersRequest({}, 'Bearer normal_user_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'user-normal-1',
          email: 'user@example.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          app_metadata: { role: 'user', provider: 'email' }
        }),
        { status: 200 }
      )
  });
  assert(
    normalUserDash.status === 403 && normalUserUsers.status === 403,
    'Standard authenticated user receives 403 Forbidden on admin endpoints'
  );

  // Scenario 5: Forged or modified role claim -> rejected (403)
  console.log('Test 5 (Scenario 5): Forged user_metadata / non-super_admin role / mismatched directory rejected...');
  const spoofedUserMeta = await handleAdminSessionRequest('Bearer spoofed_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'user-spoof-1',
          email: 'muhammedmusthafalinkdin@gmail.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          user_metadata: { role: 'super_admin', is_admin: true },
          app_metadata: { role: 'user' }
        }),
        { status: 200 }
      )
  });
  const insufficientRole = await handleAdminSessionRequest('Bearer partial_role_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'user-partial-1',
          email: 'muhammedmusthafalinkdin@gmail.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          app_metadata: { role: 'admin' }
        }),
        { status: 200 }
      )
  });
  const wrongOwnerEmail = await handleAdminSessionRequest('Bearer forged_other_email_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'user-other-1',
          email: 'attacker@example.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          app_metadata: { role: 'super_admin' }
        }),
        { status: 200 }
      )
  });
  const rpcUserMismatch = await handleAdminSessionRequest('Bearer mismatched_uid_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({
            id: 'owner-uid-1',
            email: 'muhammedmusthafalinkdin@gmail.com',
            email_confirmed_at: '2026-11-12T08:00:00Z',
            app_metadata: { role: 'super_admin' }
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          is_admin: true,
          role: 'super_admin',
          app_metadata_role: 'super_admin',
          email: 'muhammedmusthafalinkdin@gmail.com',
          user_id: 'different-uid-999'
        }),
        { status: 200 }
      );
    }
  });
  assert(
    spoofedUserMeta.status === 403 &&
      insufficientRole.status === 403 &&
      wrongOwnerEmail.status === 403 &&
      rpcUserMismatch.status === 403,
    'Forged user_metadata, lower role, non-owner email, and mismatched user_id all reject with 403'
  );

  // Scenario 1: Owner admin -> authorized (200) across session, dashboard, and users
  console.log('Test 6 (Scenario 1): Owner super_admin authorizes cleanly across all endpoints...');
  const ownerFetch: typeof fetch = async (url) => {
    const sUrl = String(url);
    if (sUrl.endsWith('/auth/v1/user')) {
      return new Response(
        JSON.stringify({
          id: 'admin-uuid-001',
          email: 'muhammedmusthafalinkdin@gmail.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          last_sign_in_at: '2026-12-01T03:00:00Z',
          app_metadata: { role: 'super_admin', provider: 'google' }
        }),
        { status: 200 }
      );
    }
    if (sUrl.includes('/rest/v1/admin_users')) {
      return new Response(
        JSON.stringify([
          {
            user_id: 'admin-uuid-001',
            email: 'muhammedmusthafalinkdin@gmail.com',
            role: 'super_admin',
            is_active: true
          }
        ]),
        { status: 200 }
      );
    }
    if (sUrl.endsWith('/rest/v1/rpc/admin_get_dashboard_overview')) {
      return new Response(
        JSON.stringify({
          windowDays: 30,
          users: { totalUsers: 8, activeUsers30d: 5 },
          activity: { expensesCount: 22, incomesCount: 6, aiMessagesCount: 14 }
        }),
        { status: 200 }
      );
    }
    if (sUrl.endsWith('/rest/v1/rpc/admin_list_users')) {
      return new Response(
        JSON.stringify({
          users: [{ id: 'admin-uuid-001', email: 'muhammedmusthafalinkdin@gmail.com', role: 'super_admin' }],
          totalCount: 1,
          page: 1,
          pageSize: 20
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const sessionOk = await handleAdminSessionRequest('Bearer owner_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: ownerFetch
  });
  const dashOk = await handleAdminDashboardRequest(30, 'Bearer owner_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: ownerFetch
  });
  const usersOk = await handleAdminUsersRequest({ page: 1 }, 'Bearer owner_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: ownerFetch
  });
  assert(
    sessionOk.status === 200 &&
      sessionOk.body.authorized === true &&
      (sessionOk.body.admin as { role: string }).role === 'super_admin' &&
      dashOk.status === 200 &&
      (dashOk.body.users as { totalUsers: number }).totalUsers === 8 &&
      usersOk.status === 200 &&
      (usersOk.body.totalCount as number) === 1,
    'Owner super_admin accesses session, dashboard, and user directory cleanly'
  );

  // Deactivated admin row rejected even with service role
  console.log('Test 7: Inactive admin_users row denies access with 403...');
  const inactiveAdmin = await verifyAdminRequest('Bearer owner_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({
            id: 'admin-uuid-001',
            email: 'muhammedmusthafalinkdin@gmail.com',
            email_confirmed_at: '2026-11-12T08:00:00Z',
            app_metadata: { role: 'super_admin' }
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify([
          {
            user_id: 'admin-uuid-001',
            email: 'muhammedmusthafalinkdin@gmail.com',
            role: 'super_admin',
            is_active: false
          }
        ]),
        { status: 200 }
      );
    }
  });
  assert(!inactiveAdmin.authorized && inactiveAdmin.status === 403, 'Inactive admin row fails closed with 403');

  // Scenario 7: Audit logging & Auth Admin API role sync
  console.log('Test 8 (Scenario 7): Audit logging & Supabase Auth Admin API sync work securely...');
  const capturedAudit: { payload: Record<string, unknown> | null } = { payload: null };
  const capturedAuthAdmin: { body: Record<string, unknown> | null } = { body: null };

  const auditPostOk = await handleAdminAuditPostRequest(
    {
      action: 'admin_console_accessed',
      targetType: 'admin_console',
      targetId: 'session',
      metadata: { role: 'super_admin' }
    },
    'Bearer owner_jwt',
    {
      supabaseUrl: testSupabaseUrl,
      supabaseAnonKey: testAnonKey,
      supabaseServiceRoleKey: testServerKey,
      fetchImpl: async (url, init) => {
        const sUrl = String(url);
        if (sUrl.endsWith('/rest/v1/admin_audit_logs') && init?.method === 'POST') {
          capturedAudit.payload = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
          return new Response(JSON.stringify([{ id: 'audit-uuid-1' }]), { status: 201 });
        }
        return ownerFetch(url, init);
      }
    }
  );
  const badAuditAction = await handleAdminAuditPostRequest(
    { action: 'invalid spaces!' },
    'Bearer owner_jwt',
    {
      supabaseUrl: testSupabaseUrl,
      supabaseAnonKey: testAnonKey,
      supabaseServiceRoleKey: testServerKey,
      fetchImpl: ownerFetch
    }
  );
  assert(
    auditPostOk.status === 201 &&
      auditPostOk.body.recorded === true &&
      capturedAudit.payload?.action === 'admin_console_accessed' &&
      badAuditAction.status === 400,
    'Audit logging persists valid actions and rejects malformed payloads'
  );

  const syncResult = await syncOwnerAdminViaAuthAdminApi({
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: async (url, init) => {
      const sUrl = String(url);
      if (sUrl.includes('/auth/v1/admin/users?')) {
        return new Response(
          JSON.stringify({
            users: [
              {
                id: 'admin-uuid-001',
                email: 'muhammedmusthafalinkdin@gmail.com',
                app_metadata: { provider: 'google', providers: ['google'] }
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (sUrl.endsWith('/auth/v1/admin/users/admin-uuid-001') && init?.method === 'PUT') {
        capturedAuthAdmin.body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: 'admin-uuid-001' }), { status: 200 });
      }
      return new Response('{}', { status: 201 });
    }
  });
  const updatedAppMeta = capturedAuthAdmin.body?.app_metadata as
    | { provider?: string; role?: string }
    | undefined;
  assert(
    syncResult.status === 200 &&
      syncResult.body.synced === true &&
      syncResult.body.sessionRefreshRequired === true &&
      updatedAppMeta?.provider === 'google' &&
      updatedAppMeta?.role === 'super_admin' &&
      !('user_metadata' in (capturedAuthAdmin.body || {})),
    'Auth Admin API preserves existing app_metadata, sets super_admin, and never touches user_metadata'
  );

  // Scenario 8 & Static Security Audit: migration safety, env config, vercel headers, zero client secrets/mocks
  console.log('Test 9 (Scenario 8): Auditing migration, env config, Vercel headers, and zero mock/secret leaks...');
  const migrationSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261201_admin_role_rbac.sql'),
    'utf8'
  );
  assert(
    migrationSql.includes('muhammedmusthafalinkdin@gmail.com') &&
      migrationSql.includes("raw_app_meta_data->>'role', '') = 'super_admin'") &&
      migrationSql.includes('ENABLE ROW LEVEL SECURITY') &&
      migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_users') &&
      migrationSql.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.admin_audit_logs') &&
      !/CREATE\s+TRIGGER[\s\S]{0,120}ON\s+auth\.users/i.test(migrationSql) &&
      migrationSql.includes('SECURITY DEFINER') &&
      migrationSql.includes("SET search_path = ''"),
    'Migration enforces super_admin, strict RLS without client writes, and does not attach triggers to auth.users'
  );

  const forbiddenTableMutation =
    /\b(?:TRUNCATE|DROP\s+TABLE|DELETE\s+FROM)\b[\s\S]{0,80}\b(?:expenses|incomes|attendance_records|salary_configs|salary_payouts|debts|debt_repayments|savings_goals|savings_transactions|goals|notes|profiles|user_settings)\b/i;
  assert(
    !forbiddenTableMutation.test(migrationSql),
    'Migration never drops, truncates, or deletes existing user/financial records'
  );

  const envExample = fs.readFileSync(path.join(rootDir, '.env.example'), 'utf8');
  assert(
    envExample.includes('\nSUPABASE_URL=') &&
      envExample.includes('\nSUPABASE_SERVICE_ROLE_KEY=') &&
      !envExample.includes('VITE_SUPABASE_SERVICE_ROLE_KEY'),
    '.env.example defines server-only SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY without VITE_ prefix'
  );

  const vercelJson = fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8');
  assert(
    vercelJson.includes('/api/admin/(.*)') && vercelJson.includes('no-store'),
    'vercel.json disables caching on /api/admin/* endpoints'
  );

  const gateSrc = fs.readFileSync(
    path.join(rootDir, 'src/components/admin/AdminAuthGate.tsx'),
    'utf8'
  );
  assert(
    gateSrc.includes('refreshSession()') &&
      gateSrc.includes("role === 'super_admin'") &&
      gateSrc.includes('onRedirectToLogin') &&
      gateSrc.includes('onRedirectNonAdmin'),
    'AdminAuthGate enforces super_admin, handles session refresh, and redirects unauthorized users'
  );

  const adminSrcFiles = collectFiles(path.join(rootDir, 'src/components/admin'), ['.ts', '.tsx']);
  for (const filePath of adminSrcFiles) {
    const rel = path.relative(rootDir, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    assert(
      !content.includes('PLACEHOLDER_') &&
        !content.includes('musthafacz13@gmail.com') &&
        !content.includes('example.test') &&
        !/service_role|SUPABASE_SERVICE_ROLE/i.test(content),
      `Zero mock data or service_role references in ${rel}`
    );
  }

  console.log('All OVELIS Backend RBAC & Super Admin Security checks passed!');
}

runAdminAuthTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
