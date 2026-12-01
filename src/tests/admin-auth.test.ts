/**
 * OVELIS Admin Server-Side RBAC & Gatekeeper Regression Suite
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  handleAdminAuditPostRequest,
  handleAdminSessionRequest,
  verifyAdminRequest
} from '../../api/_lib/adminAuth';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Admin auth assertion failed: ${message}`);
  }
}

async function runAdminAuthTests() {
  console.log('--- Running OVELIS Admin Authorization & RBAC Suite ---');

  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const testSupabaseUrl = 'https://example-project.supabase.co';
  const testAnonKey = 'anon-public-test-key';
  const testServerKey = 'server-secret-test-key';

  // 1. Fail closed when Supabase is unconfigured
  console.log('Test 1: Fails closed (503) when Supabase server config is missing...');
  const unconfigured = await verifyAdminRequest('Bearer tok_123', {
    supabaseUrl: '',
    supabaseAnonKey: ''
  });
  assert(
    !unconfigured.authorized && unconfigured.status === 503 && unconfigured.code === 'supabase_unconfigured',
    `Expected 503 supabase_unconfigured, got ${unconfigured.status}/${unconfigured.code}`
  );

  // 2. Reject missing or malformed Bearer token
  console.log('Test 2: Rejects missing/malformed Bearer token with 401...');
  const missingToken = await verifyAdminRequest(undefined, {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey
  });
  assert(!missingToken.authorized && missingToken.status === 401, 'Missing Bearer header returns 401');

  // 3. Reject invalid/expired Supabase JWT
  console.log('Test 3: Rejects invalid JWT from Supabase /auth/v1/user with 401...');
  const invalidJwt = await handleAdminSessionRequest('Bearer expired_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () => new Response(JSON.stringify({ msg: 'Invalid JWT' }), { status: 401 })
  });
  assert(invalidJwt.status === 401 && invalidJwt.body.authorized === false, 'Expired JWT returns 401');

  // 4. Reject unconfirmed email user with 403
  console.log('Test 4: Rejects unconfirmed email user with 403...');
  const unconfirmed = await verifyAdminRequest('Bearer valid_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'user-1',
          email: 'muhammedmusthafalinkdin@gmail.com',
          email_confirmed_at: null
        }),
        { status: 200 }
      )
  });
  assert(!unconfirmed.authorized && unconfirmed.status === 403, 'Unconfirmed email fails closed with 403');

  // 5. Reject authenticated non-admin user with 403 via PostgreSQL RPC
  console.log('Test 5: Rejects authenticated standard user via RPC with 403...');
  const nonAdmin = await handleAdminSessionRequest('Bearer std_user_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({
            id: 'user-std-1',
            email: 'standard.user@example.com',
            email_confirmed_at: '2026-11-15T10:00:00Z'
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          is_admin: false,
          role: null,
          email: null,
          user_id: 'user-std-1'
        }),
        { status: 200 }
      );
    }
  });
  assert(nonAdmin.status === 403 && nonAdmin.body.authorized === false, 'Non-admin user receives 403 Forbidden');

  // 6. Authorize official OVELIS Super Admin via PostgreSQL RPC
  console.log('Test 6: Authorizes muhammedmusthafalinkdin@gmail.com via PostgreSQL RPC...');
  const rpcAdmin = await handleAdminSessionRequest('Bearer admin_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({
            id: 'admin-uuid-001',
            email: 'muhammedmusthafalinkdin@gmail.com',
            email_confirmed_at: '2026-11-12T08:00:00Z',
            last_sign_in_at: '2026-12-01T02:00:00Z'
          }),
          { status: 200 }
        );
      }
      if (String(url).endsWith('/rest/v1/rpc/get_my_admin_status')) {
        return new Response(
          JSON.stringify({
            is_admin: true,
            role: 'super_admin',
            email: 'muhammedmusthafalinkdin@gmail.com',
            user_id: 'admin-uuid-001',
            verified_at: '2026-12-01T03:00:00Z'
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }
  });
  assert(
    rpcAdmin.status === 200 &&
      rpcAdmin.body.authorized === true &&
      (rpcAdmin.body.admin as { email: string; role: string }).email === 'muhammedmusthafalinkdin@gmail.com' &&
      (rpcAdmin.body.admin as { role: string }).role === 'super_admin',
    'Verified super_admin authorizes cleanly via RPC'
  );

  // 7. Inactive row in admin_users denies even if server key is configured
  console.log('Test 7: Server directory denies inactive admin row with 403...');
  const inactiveAdmin = await verifyAdminRequest('Bearer admin_jwt', {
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
            app_metadata: { role: 'super_admin', is_admin: true }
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
  assert(!inactiveAdmin.authorized && inactiveAdmin.status === 403, 'Deactivated admin row is rejected with 403');

  // 8. Fails closed with 503 when RBAC migration has not been applied yet
  console.log('Test 8: Fails closed (503 admin_schema_missing) if migration is not applied...');
  const schemaMissing = await verifyAdminRequest('Bearer admin_jwt', {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/auth/v1/user')) {
        return new Response(
          JSON.stringify({
            id: 'admin-uuid-001',
            email: 'muhammedmusthafalinkdin@gmail.com',
            email_confirmed_at: '2026-11-12T08:00:00Z'
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.get_my_admin_status' }),
        { status: 404 }
      );
    }
  });
  assert(
    !schemaMissing.authorized && schemaMissing.status === 503 && schemaMissing.code === 'admin_schema_missing',
    'Missing RBAC schema returns 503 admin_schema_missing'
  );

  // 9. Audit POST rejects invalid action payloads
  console.log('Test 9: Audit logging validates action identifiers...');
  const badAudit = await handleAdminAuditPostRequest(
    { action: 'invalid action with spaces!' },
    'Bearer admin_jwt',
    {
      supabaseUrl: testSupabaseUrl,
      supabaseAnonKey: testAnonKey,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/auth/v1/user')) {
          return new Response(
            JSON.stringify({
              id: 'admin-uuid-001',
              email: 'muhammedmusthafalinkdin@gmail.com',
              email_confirmed_at: '2026-11-12T08:00:00Z'
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            is_admin: true,
            role: 'super_admin',
            email: 'muhammedmusthafalinkdin@gmail.com',
            user_id: 'admin-uuid-001'
          }),
          { status: 200 }
        );
      }
    }
  );
  assert(badAudit.status === 400, 'Rejects malformed audit action with 400');

  // 10. Structural safety check on migration & routing files
  console.log('Test 10: Auditing migration safety and /admin gatekeeper wiring...');
  const migrationSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261201_admin_role_rbac.sql'),
    'utf8'
  );
  assert(
    migrationSql.includes('muhammedmusthafalinkdin@gmail.com') &&
      migrationSql.includes('super_admin') &&
      migrationSql.includes('ENABLE ROW LEVEL SECURITY') &&
      migrationSql.includes('SECURITY DEFINER') &&
      migrationSql.includes("SET search_path = ''") &&
      migrationSql.includes('GRANT EXECUTE ON FUNCTION public.get_my_admin_status() TO authenticated'),
    'Migration defines strict RLS, SECURITY DEFINER RPCs, and super_admin assignment for muhammedmusthafalinkdin@gmail.com'
  );

  const forbiddenTableMutation =
    /\b(?:TRUNCATE|DROP\s+TABLE|DELETE\s+FROM)\b[\s\S]{0,80}\b(?:expenses|incomes|attendance_records|salary_configs|salary_payouts|debts|debt_repayments|savings_goals|savings_transactions|goals|notes|profiles|user_settings)\b/i;
  assert(
    !forbiddenTableMutation.test(migrationSql),
    'Migration never drops, truncates, or deletes any existing user or financial records'
  );

  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  const gateSrc = fs.readFileSync(path.join(rootDir, 'src/components/admin/AdminAuthGate.tsx'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');

  assert(
    appSrc.includes('<AdminAuthGate') && !appSrc.includes('<AdminConsole'),
    'App.tsx gates /admin exclusively through AdminAuthGate'
  );
  assert(
    gateSrc.includes('/api/admin/session') && gateSrc.includes("get_my_admin_status"),
    'AdminAuthGate verifies admin privileges via server endpoint and PostgreSQL RPC'
  );
  assert(
    serverSrc.includes('/api/admin/session') &&
      serverSrc.includes('/api/admin/audit') &&
      serverSrc.includes("'/admin'"),
    'server.ts mounts admin API endpoints and serves /admin in production'
  );

  console.log('All OVELIS Admin Authorization & RBAC checks passed!');
}

runAdminAuthTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
