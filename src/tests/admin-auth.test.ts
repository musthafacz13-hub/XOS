/**
 * OVELIS Admin Production Backend RBAC, Modules & Security Regression Suite
 * Covers:
 *  1. Owner super_admin authorization -> 200 across all 9 admin API modules
 *  2. Normal authenticated user -> HTTP 403 across all 9 admin API modules
 *  3. Unauthenticated user -> HTTP 401 across all 9 admin API modules
 *  4. Expired / invalid / malformed session -> rejected (401)
 *  5. Forged user_metadata / non-owner email / insufficient role -> rejected (403)
 *  6. Missing environment variables / missing server admin key -> fail closed (503)
 *  7. Audit logging, Auth Admin API sync, and CRUD/validation on roles, announcements, support, plans, settings
 *  8. Fail-closed AdminAuthGate (zero RPC client fallback), serverless decoupling, <=12 Vercel functions, migration safety
 */

import fs from 'node:fs';
import path from 'node:path';
import { apiOptimization } from '../services/apiClient';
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
import {
  handleAdminAnnouncementsDeleteRequest,
  handleAdminAnnouncementsGetRequest,
  handleAdminAnnouncementsPatchRequest,
  handleAdminAnnouncementsPostRequest,
  handleAdminPlansGetRequest,
  handleAdminPlansPatchRequest,
  handleAdminPlansPostRequest,
  handleAdminRolesGetRequest,
  handleAdminRolesPatchRequest,
  handleAdminRolesPostRequest,
  handleAdminSettingsGetRequest,
  handleAdminSettingsPutRequest,
  handleAdminSupportGetRequest,
  handleAdminSupportPatchRequest,
  handleAdminSupportPostRequest
} from '../../api/_lib/adminModules';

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
  console.log('--- Running OVELIS Backend RBAC, Admin Modules & Security Suite ---');

  const rootDir = path.resolve(import.meta.dirname, '..', '..');
  const testSupabaseUrl = 'https://example-project.supabase.co';
  const testAnonKey = 'anon-public-test-key';
  const testServerKey = 'server-secret-test-key';
  const validUuid = '11111111-2222-4333-8444-555555555555';
  const validUuid2 = '22222222-3333-4444-8555-666666666666';

  // 1. Missing environment variables -> fail closed (503)
  console.log('Test 1: Missing env vars fail closed with 503...');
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

  // 2. Unauthenticated requests -> HTTP 401 across ALL 9 admin endpoints
  console.log('Test 2: Unauthenticated requests return 401 across all 9 admin APIs...');
  const baseCfg = { supabaseUrl: testSupabaseUrl, supabaseAnonKey: testAnonKey };
  const unauthResponses = await Promise.all([
    handleAdminSessionRequest(undefined, baseCfg),
    handleAdminDashboardRequest(30, undefined, baseCfg),
    handleAdminUsersRequest({}, undefined, baseCfg),
    handleAdminAuditGetRequest(undefined, baseCfg),
    handleAdminAuditPostRequest({ action: 'test_action' }, undefined, baseCfg),
    handleAdminRolesGetRequest(undefined, baseCfg),
    handleAdminRolesPostRequest({ email: 'a@example.com' }, undefined, baseCfg),
    handleAdminRolesPatchRequest({ userId: validUuid, isActive: false }, undefined, baseCfg),
    handleAdminAnnouncementsGetRequest(undefined, baseCfg),
    handleAdminAnnouncementsPostRequest({ title: 'Hi', body: 'Hello' }, undefined, baseCfg),
    handleAdminAnnouncementsPatchRequest({ id: validUuid, isPublished: true }, undefined, baseCfg),
    handleAdminAnnouncementsDeleteRequest(validUuid, undefined, baseCfg),
    handleAdminSupportGetRequest(undefined, undefined, baseCfg),
    handleAdminSupportPostRequest({ ticketId: validUuid, message: 'Reply' }, undefined, baseCfg),
    handleAdminSupportPatchRequest({ ticketId: validUuid, status: 'resolved' }, undefined, baseCfg),
    handleAdminPlansGetRequest(undefined, baseCfg),
    handleAdminPlansPostRequest({ kind: 'plan', code: 'pro', name: 'Pro' }, undefined, baseCfg),
    handleAdminPlansPatchRequest({ kind: 'plan', id: validUuid, isActive: false }, undefined, baseCfg),
    handleAdminSettingsGetRequest(undefined, baseCfg),
    handleAdminSettingsPutRequest({ maintenance_mode: true }, undefined, baseCfg)
  ]);
  assert(
    unauthResponses.every((r) => r.status === 401),
    'All 9 admin endpoints (all HTTP verbs) reject unauthenticated requests with 401'
  );

  // 3. Expired / invalid / malformed session -> rejected (401)
  console.log('Test 3: Expired or invalid JWT rejected with 401...');
  const invalidJwt = await handleAdminSessionRequest('Bearer expired_jwt_token', {
    ...baseCfg,
    fetchImpl: async () => new Response(JSON.stringify({ msg: 'JWT expired' }), { status: 401 })
  });
  const malformedBearer = await verifyAdminRequest('Bearer token with spaces\n', baseCfg);
  assert(
    invalidJwt.status === 401 &&
      invalidJwt.body.authorized === false &&
      !malformedBearer.authorized &&
      malformedBearer.status === 401,
    'Expired or malformed Bearer tokens return 401'
  );

  // 4. Normal authenticated user -> HTTP 403 across ALL 9 admin endpoints
  console.log('Test 4: Normal authenticated user returns 403 across all 9 admin APIs...');
  const normalUserFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        id: 'user-normal-1',
        email: 'user@example.com',
        email_confirmed_at: '2026-11-12T08:00:00Z',
        app_metadata: { role: 'user', provider: 'email' }
      }),
      { status: 200 }
    );
  const normalCfg = {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: normalUserFetch
  };
  const normalResponses = await Promise.all([
    handleAdminSessionRequest('Bearer normal_user_jwt', normalCfg),
    handleAdminDashboardRequest(30, 'Bearer normal_user_jwt', normalCfg),
    handleAdminUsersRequest({}, 'Bearer normal_user_jwt', normalCfg),
    handleAdminAuditGetRequest('Bearer normal_user_jwt', normalCfg),
    handleAdminAuditPostRequest({ action: 'x' }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminRolesGetRequest('Bearer normal_user_jwt', normalCfg),
    handleAdminRolesPostRequest({ email: 'a@example.com' }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminRolesPatchRequest({ userId: validUuid, isActive: false }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminAnnouncementsGetRequest('Bearer normal_user_jwt', normalCfg),
    handleAdminAnnouncementsPostRequest({ title: 'Hi', body: 'Hello' }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminAnnouncementsPatchRequest({ id: validUuid, isPublished: true }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminAnnouncementsDeleteRequest(validUuid, 'Bearer normal_user_jwt', normalCfg),
    handleAdminSupportGetRequest(undefined, 'Bearer normal_user_jwt', normalCfg),
    handleAdminSupportPostRequest({ ticketId: validUuid, message: 'Reply' }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminSupportPatchRequest({ ticketId: validUuid, status: 'resolved' }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminPlansGetRequest('Bearer normal_user_jwt', normalCfg),
    handleAdminPlansPostRequest({ kind: 'plan', code: 'pro', name: 'Pro' }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminPlansPatchRequest({ kind: 'plan', id: validUuid, isActive: false }, 'Bearer normal_user_jwt', normalCfg),
    handleAdminSettingsGetRequest('Bearer normal_user_jwt', normalCfg),
    handleAdminSettingsPutRequest({ maintenance_mode: true }, 'Bearer normal_user_jwt', normalCfg)
  ]);
  assert(
    normalResponses.every((r) => r.status === 403 && r.body.code === 'forbidden'),
    'Standard authenticated user receives opaque 403 Forbidden (code: forbidden) across all 9 admin APIs'
  );

  // 5. Forged user_metadata / non-super_admin role / mismatched directory -> rejected (403)
  console.log('Test 5: Forged user_metadata / lower role / non-owner email / mismatched uid rejected...');
  const spoofedUserMeta = await handleAdminSessionRequest('Bearer spoofed_jwt', {
    ...baseCfg,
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
    ...baseCfg,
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
    ...baseCfg,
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
    ...baseCfg,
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
      insufficientRole.body.code === 'ADMIN_ROLE_MISMATCH' &&
      wrongOwnerEmail.status === 403 &&
      wrongOwnerEmail.body.code === 'forbidden' &&
      rpcUserMismatch.status === 403 &&
      rpcUserMismatch.body.code === 'ADMIN_ROLE_MISMATCH',
    'Forged user_metadata, lower role, non-owner email (opaque forbidden), and mismatched user_id all reject with 403'
  );

  // 6. Owner super_admin -> authorized (200/201) across ALL 9 endpoints + full CRUD/audit verification
  console.log('Test 6: Owner super_admin succeeds across all 9 admin modules with audit logs...');
  const recordedAudits: Array<Record<string, unknown>> = [];

  const ownerFetch: typeof fetch = async (url, init) => {
    const sUrl = String(url);
    const method = (init?.method || 'GET').toUpperCase();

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
    if (sUrl.includes('/auth/v1/admin/users?')) {
      return new Response(
        JSON.stringify({
          users: [
            {
              id: validUuid2,
              email: 'delegate@example.com',
              app_metadata: { provider: 'email' }
            }
          ]
        }),
        { status: 200 }
      );
    }
    if (sUrl.includes('/auth/v1/admin/users/') && method === 'PUT') {
      return new Response(JSON.stringify({ id: validUuid2 }), { status: 200 });
    }
    if (sUrl.includes('/auth/v1/admin/users/') && method === 'GET') {
      return new Response(JSON.stringify({ id: validUuid2, app_metadata: { role: 'admin' } }), {
        status: 200
      });
    }
    if (sUrl.includes('/rest/v1/admin_users')) {
      if (method === 'GET' && sUrl.includes(`user_id=eq.${encodeURIComponent(validUuid)}`)) {
        return new Response(
          JSON.stringify([
            {
              user_id: validUuid,
              email: 'muhammedmusthafalinkdin@gmail.com',
              role: 'super_admin',
              is_active: true
            }
          ]),
          { status: 200 }
        );
      }
      if (method === 'GET') {
        return new Response(
          JSON.stringify([
            {
              id: validUuid,
              user_id: 'admin-uuid-001',
              email: 'muhammedmusthafalinkdin@gmail.com',
              role: 'super_admin',
              is_active: true
            }
          ]),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify([{ id: validUuid2, user_id: validUuid2, email: 'delegate@example.com', role: 'admin', is_active: true }]),
        { status: 200 }
      );
    }
    if (sUrl.includes('/rest/v1/admin_audit_logs')) {
      if (method === 'POST') {
        recordedAudits.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify([{ id: 'audit-uuid-1' }]), { status: 201 });
      }
      return new Response(JSON.stringify([{ id: 'audit-uuid-1', action: 'admin_console_accessed' }]), {
        status: 200
      });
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
    if (sUrl.includes('/rest/v1/admin_announcements')) {
      if (method === 'GET') return new Response(JSON.stringify([{ id: validUuid, title: 'Live' }]), { status: 200 });
      if (method === 'DELETE') return new Response(JSON.stringify([{ id: validUuid }]), { status: 200 });
      return new Response(JSON.stringify([{ id: validUuid, title: 'Updated' }]), { status: 201 });
    }
    if (sUrl.includes('/rest/v1/support_tickets')) {
      if (method === 'GET') return new Response(JSON.stringify([{ id: validUuid, subject: 'Help' }]), { status: 200 });
      return new Response(JSON.stringify([{ id: validUuid, status: 'resolved' }]), { status: 200 });
    }
    if (sUrl.includes('/rest/v1/support_ticket_messages')) {
      if (method === 'GET') return new Response(JSON.stringify([{ id: validUuid2, ticket_id: validUuid }]), { status: 200 });
      return new Response(JSON.stringify([{ id: validUuid2, message: 'Resolved' }]), { status: 201 });
    }
    if (sUrl.includes('/rest/v1/subscription_plans')) {
      if (method === 'GET') return new Response(JSON.stringify([{ id: validUuid, code: 'free', name: 'Free' }]), { status: 200 });
      return new Response(JSON.stringify([{ id: validUuid, code: 'pro', name: 'Pro' }]), { status: 201 });
    }
    if (sUrl.includes('/rest/v1/user_subscriptions')) {
      if (method === 'GET') return new Response(JSON.stringify([{ id: validUuid2, user_id: validUuid, status: 'active' }]), { status: 200 });
      return new Response(JSON.stringify([{ id: validUuid2, status: 'canceled' }]), { status: 200 });
    }
    if (sUrl.includes('/rest/v1/admin_settings')) {
      if (method === 'GET') {
        return new Response(
          JSON.stringify([{ key: 'maintenance_mode', value: { value: true } }]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([{ key: 'maintenance_mode' }]), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const ownerCfg = {
    supabaseUrl: testSupabaseUrl,
    supabaseAnonKey: testAnonKey,
    supabaseServiceRoleKey: testServerKey,
    fetchImpl: ownerFetch
  };

  const sessionOk = await handleAdminSessionRequest('Bearer owner_jwt', ownerCfg);
  const dashOk = await handleAdminDashboardRequest(30, 'Bearer owner_jwt', ownerCfg);
  const usersOk = await handleAdminUsersRequest({ page: 1 }, 'Bearer owner_jwt', ownerCfg);
  const auditGetOk = await handleAdminAuditGetRequest('Bearer owner_jwt', ownerCfg);
  const rolesGetOk = await handleAdminRolesGetRequest('Bearer owner_jwt', ownerCfg);
  const rolesPostOk = await handleAdminRolesPostRequest(
    { email: 'delegate@example.com', role: 'admin' },
    'Bearer owner_jwt',
    ownerCfg
  );
  const annGetOk = await handleAdminAnnouncementsGetRequest('Bearer owner_jwt', ownerCfg);
  const annPostOk = await handleAdminAnnouncementsPostRequest(
    { title: 'Maintenance Window', body: 'Scheduled update.', severity: 'info', audience: 'all', isPublished: true },
    'Bearer owner_jwt',
    ownerCfg
  );
  const annPatchOk = await handleAdminAnnouncementsPatchRequest(
    { id: validUuid, isPublished: false },
    'Bearer owner_jwt',
    ownerCfg
  );
  const annDelOk = await handleAdminAnnouncementsDeleteRequest(validUuid, 'Bearer owner_jwt', ownerCfg);
  const supGetOk = await handleAdminSupportGetRequest('open', 'Bearer owner_jwt', ownerCfg);
  const supPostOk = await handleAdminSupportPostRequest(
    { ticketId: validUuid, message: 'We have resolved this for you.' },
    'Bearer owner_jwt',
    ownerCfg
  );
  const supPatchOk = await handleAdminSupportPatchRequest(
    { ticketId: validUuid, status: 'resolved' },
    'Bearer owner_jwt',
    ownerCfg
  );
  const plansGetOk = await handleAdminPlansGetRequest('Bearer owner_jwt', ownerCfg);
  const plansPostOk = await handleAdminPlansPostRequest(
    { kind: 'plan', code: 'pro', name: 'Pro', priceMonthly: 499, priceYearly: 4990, aiMonthlyLimit: 500 },
    'Bearer owner_jwt',
    ownerCfg
  );
  const plansPatchOk = await handleAdminPlansPatchRequest(
    { kind: 'subscription', id: validUuid2, status: 'canceled' },
    'Bearer owner_jwt',
    ownerCfg
  );
  const settingsGetOk = await handleAdminSettingsGetRequest('Bearer owner_jwt', ownerCfg);
  const settingsPutOk = await handleAdminSettingsPutRequest(
    { maintenance_mode: false, audit_retention_days: 365 },
    'Bearer owner_jwt',
    ownerCfg
  );

  assert(
    sessionOk.status === 200 &&
      dashOk.status === 200 &&
      usersOk.status === 200 &&
      auditGetOk.status === 200 &&
      rolesGetOk.status === 200 &&
      rolesPostOk.status === 200 &&
      annGetOk.status === 200 &&
      annPostOk.status === 201 &&
      annPatchOk.status === 200 &&
      annDelOk.status === 200 &&
      supGetOk.status === 200 &&
      supPostOk.status === 201 &&
      supPatchOk.status === 200 &&
      plansGetOk.status === 200 &&
      plansPostOk.status === 201 &&
      plansPatchOk.status === 200 &&
      settingsGetOk.status === 200 &&
      (settingsGetOk.body.settings as { maintenance_mode?: boolean }).maintenance_mode === true &&
      settingsPutOk.status === 200 &&
      recordedAudits.length >= 9,
    'Owner super_admin succeeds across all 9 modules and records audit logs for mutations'
  );

  // Guardrails: Owner protection, non-owner super_admin block, write fails without service role, input validation
  console.log('Test 7: Role protection, missing server key fail-closed on writes, and input validation...');
  const blockNonOwnerSuperAdmin = await handleAdminRolesPostRequest(
    { email: 'someone@example.com', role: 'super_admin' },
    'Bearer owner_jwt',
    ownerCfg
  );
  const blockOwnerDeactivate = await handleAdminRolesPatchRequest(
    { userId: validUuid, isActive: false },
    'Bearer owner_jwt',
    ownerCfg
  );
  const writeWithoutServiceRole = await handleAdminSettingsPutRequest(
    { maintenance_mode: true },
    'Bearer owner_jwt',
    {
      supabaseUrl: testSupabaseUrl,
      supabaseAnonKey: testAnonKey,
      supabaseServiceRoleKey: '',
      fetchImpl: ownerFetch
    }
  );
  const invalidAuditSchemaMissing = await handleAdminAuditGetRequest('Bearer owner_jwt', {
    ...ownerCfg,
    fetchImpl: async (url) => {
      if (String(url).includes('admin_audit_logs')) {
        return new Response(JSON.stringify({ code: '42P01', message: 'relation does not exist' }), { status: 404 });
      }
      return ownerFetch(url);
    }
  });
  const badRetention = await handleAdminSettingsPutRequest(
    { audit_retention_days: 5 },
    'Bearer owner_jwt',
    ownerCfg
  );

  assert(
    blockNonOwnerSuperAdmin.status === 403 &&
      blockOwnerDeactivate.status === 400 &&
      writeWithoutServiceRole.status === 503 &&
      invalidAuditSchemaMissing.status === 503 &&
      badRetention.status === 400,
    'Owner protection, missing service-key 503, missing schema 503, and validation checks succeed'
  );

  // Inactive admin row rejected even with service role
  console.log('Test 8: Inactive admin_users row denies access with 403...');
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
  assert(
    !inactiveAdmin.authorized &&
      inactiveAdmin.status === 403 &&
      inactiveAdmin.code === 'ADMIN_ACCOUNT_INACTIVE',
    'Inactive admin row fails closed with 403 ADMIN_ACCOUNT_INACTIVE'
  );

  // Test 8b: Complete Owner Diagnostic Codes & Non-Service-Role Fallback
  console.log('Test 8b: Owner diagnostic codes (OWNER_ROLE_MISSING, ADMIN_DIRECTORY_RECORD_MISSING, ADMIN_ROLE_MISMATCH, SUPABASE_PROJECT_MISMATCH, OWNER_EMAIL_UNCONFIRMED)...');
  const ownerMissingRole = await verifyAdminRequest('Bearer owner_jwt', {
    ...baseCfg,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'admin-uuid-001',
          email: 'muhammedmusthafalinkdin@gmail.com',
          email_confirmed_at: '2026-11-12T08:00:00Z',
          app_metadata: { provider: 'google' }
        }),
        { status: 200 }
      )
  });
  const ownerUnconfirmed = await verifyAdminRequest('Bearer owner_jwt', {
    ...baseCfg,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: 'admin-uuid-001',
          email: 'muhammedmusthafalinkdin@gmail.com',
          email_confirmed_at: null,
          app_metadata: { role: 'super_admin' }
        }),
        { status: 200 }
      )
  });
  const ownerDirMissingService = await verifyAdminRequest('Bearer owner_jwt', {
    ...baseCfg,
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
      return new Response(JSON.stringify([]), { status: 200 });
    }
  });
  const ownerDirMissingRpcFallback = await verifyAdminRequest('Bearer owner_jwt', {
    ...baseCfg,
    fetchImpl: async (url) => {
      const sUrl = String(url);
      if (sUrl.endsWith('/auth/v1/user')) {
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
      if (sUrl.endsWith('/rest/v1/rpc/get_my_admin_status')) {
        return new Response(
          JSON.stringify({ is_admin: false, user_id: 'admin-uuid-001', diagnostic_code: null }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
  });
  const ownerDirectoryRoleMismatch = await verifyAdminRequest('Bearer owner_jwt', {
    ...baseCfg,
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
            role: 'admin',
            is_active: true
          }
        ]),
        { status: 200 }
      );
    }
  });
  const projectMismatch = await verifyAdminRequest('Bearer owner_jwt', {
    supabaseUrl: 'https://project-a.supabase.co',
    viteSupabaseUrl: 'https://project-b.supabase.co',
    supabaseAnonKey: testAnonKey
  });

  assert(
    ownerMissingRole.status === 403 &&
      ownerMissingRole.code === 'OWNER_ROLE_MISSING' &&
      ownerUnconfirmed.status === 403 &&
      ownerUnconfirmed.code === 'OWNER_EMAIL_UNCONFIRMED' &&
      ownerDirMissingService.status === 403 &&
      ownerDirMissingService.code === 'ADMIN_DIRECTORY_RECORD_MISSING' &&
      ownerDirMissingRpcFallback.status === 403 &&
      ownerDirMissingRpcFallback.code === 'ADMIN_DIRECTORY_RECORD_MISSING' &&
      ownerDirectoryRoleMismatch.status === 403 &&
      ownerDirectoryRoleMismatch.code === 'ADMIN_ROLE_MISMATCH' &&
      projectMismatch.status === 503 &&
      projectMismatch.code === 'SUPABASE_PROJECT_MISMATCH',
    'All owner authorization failure diagnostics resolve accurately while preserving fail-closed HTTP statuses'
  );

  // Auth Admin API sync check
  console.log('Test 9: Supabase Auth Admin API sync check & stale user_id reconciliation...');
  const capturedAuthAdmin: { body: Record<string, unknown> | null; patchedStaleRow: boolean } = {
    body: null,
    patchedStaleRow: false
  };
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
                email_confirmed_at: '2026-11-12T08:00:00Z',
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
      if (sUrl.includes('/rest/v1/admin_users?email=ilike.') && init?.method === 'GET') {
        return new Response(
          JSON.stringify([{ id: 'row-stale-1', user_id: 'old-deleted-uuid' }]),
          { status: 200 }
        );
      }
      if (sUrl.includes('/rest/v1/admin_users?id=eq.row-stale-1') && init?.method === 'PATCH') {
        capturedAuthAdmin.patchedStaleRow = true;
        return new Response(null, { status: 204 });
      }
      return new Response('{}', { status: 201 });
    }
  });
  const updatedAppMeta = capturedAuthAdmin.body?.app_metadata as { provider?: string; role?: string } | undefined;
  assert(
    syncResult.status === 200 &&
      syncResult.body.synced === true &&
      syncResult.body.emailConfirmed === true &&
      capturedAuthAdmin.patchedStaleRow === true &&
      updatedAppMeta?.provider === 'google' &&
      updatedAppMeta?.role === 'super_admin' &&
      !('user_metadata' in (capturedAuthAdmin.body || {})),
    'Auth Admin API preserves app_metadata, reconciles stale admin_users user_id, sets super_admin, and never touches user_metadata'
  );

  // Static & Architectural Security Audit
  console.log('Test 10: Auditing migrations, routes, serverless decoupling, AdminAuthGate, and zero mock/secret leaks...');
  const rbacSql = fs.readFileSync(path.join(rootDir, 'supabase/migrations/20261201_admin_role_rbac.sql'), 'utf8');
  const modulesSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261201_admin_console_modules.sql'),
    'utf8'
  );
  const combinedSql = `${rbacSql}\n${modulesSql}`;
  assert(
    rbacSql.includes('muhammedmusthafalinkdin@gmail.com') &&
      rbacSql.includes("raw_app_meta_data->>'role', '') = 'super_admin'") &&
      rbacSql.includes("to_jsonb(us)->>'currency_code'") &&
      rbacSql.includes("'diagnostic_code'") &&
      rbacSql.includes('ADD COLUMN IF NOT EXISTS assigned_by') &&
      modulesSql.includes('admin_announcements') &&
      modulesSql.includes("to_regclass('public.announcements')") &&
      modulesSql.includes('support_tickets') &&
      modulesSql.includes('subscription_plans') &&
      modulesSql.includes('user_subscriptions') &&
      modulesSql.includes('admin_settings') &&
      combinedSql.includes('ENABLE ROW LEVEL SECURITY') &&
      !/CREATE\s+TRIGGER[\s\S]{0,120}ON\s+auth\.users/i.test(combinedSql) &&
      combinedSql.includes('SECURITY DEFINER') &&
      combinedSql.includes("SET search_path = ''"),
    'Migrations enforce super_admin, emit owner diagnostics, reconcile drift/announcements, secure all module tables with RLS, and avoid auth.users triggers'
  );

  const forbiddenTableMutation =
    /\b(?:TRUNCATE|DROP\s+TABLE|DELETE\s+FROM)\b[\s\S]{0,80}\b(?:expenses|incomes|attendance_records|salary_configs|salary_payouts|debts|debt_repayments|savings_goals|savings_transactions|goals|notes|profiles|user_settings)\b/i;
  assert(
    !forbiddenTableMutation.test(combinedSql),
    'Migrations never drop, truncate, or delete existing user/financial records'
  );

  // Verify Vercel serverless function count <= 12 and all 9 admin endpoints exist & are mounted in server.ts
  const apiDir = path.join(rootDir, 'api');
  const apiEntryFiles = collectFiles(apiDir, ['.ts']).filter(
    (p) => !p.includes(`${path.sep}_lib${path.sep}`)
  );
  assert(
    apiEntryFiles.length <= 12,
    `Vercel serverless function count (${apiEntryFiles.length}) stays within 12-function Hobby cap`
  );

  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  const expectedAdminRoutes = [
    'session',
    'audit',
    'dashboard',
    'users',
    'roles',
    'announcements',
    'support',
    'plans',
    'settings'
  ];
  for (const route of expectedAdminRoutes) {
    assert(
      fs.existsSync(path.join(apiDir, 'admin', `${route}.ts`)),
      `Vercel route api/admin/${route}.ts exists`
    );
    assert(
      serverSrc.includes(`/api/admin/${route}`),
      `Express server.ts mounts /api/admin/${route}`
    );
  }

  // Verify admin serverless libs never import heavy AI handler or @google/genai
  const adminLibFiles = ['adminAuth.ts', 'adminData.ts', 'adminModules.ts'].map((f) =>
    fs.readFileSync(path.join(apiDir, '_lib', f), 'utf8')
  );
  for (const libContent of adminLibFiles) {
    assert(
      !libContent.includes('aiHandler') &&
        !libContent.includes('@google/genai') &&
        !libContent.includes('src/services/ai'),
      'Admin serverless helpers remain decoupled from AI SDK runtime'
    );
  }

  // Verify AdminAuthGate fails closed (zero RPC client fallback!)
  const gateSrc = fs.readFileSync(path.join(rootDir, 'src/components/admin/AdminAuthGate.tsx'), 'utf8');
  assert(
    !gateSrc.includes('verifyViaDatabaseRpc') &&
      !gateSrc.includes('supabase.rpc') &&
      !gateSrc.includes('get_my_admin_status') &&
      gateSrc.includes("gateStatus === 'denied'") &&
      gateSrc.includes('refreshSession()') &&
      gateSrc.includes("role === 'super_admin'") &&
      gateSrc.includes('onRedirectToLogin') &&
      gateSrc.includes('onRedirectNonAdmin'),
    'AdminAuthGate fails closed without client-side database RPC authorization fallback'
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

  const adminSrcFiles = collectFiles(path.join(rootDir, 'src/components/admin'), ['.ts', '.tsx']);
  for (const filePath of adminSrcFiles) {
    const rel = path.relative(rootDir, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    assert(
      !content.includes('PLACEHOLDER_') &&
        !content.includes('musthafacz13@gmail.com') &&
        !content.includes('example.test') &&
        !/service_role|SUPABASE_SERVICE_ROLE/i.test(content),
      `Zero mock data or restricted server credential strings in ${rel}`
    );
  }

  // Verify zero-OTP behavior across admin session checks, retries, and AuthContext OTP rate-limiting
  console.log('Test 9: Zero OTP emails during /admin auth checks & persistent OTP rate-limit...');
  assert(
    !gateSrc.includes('signInWithOtp') && !gateSrc.includes('.resend('),
    'AdminAuthGate never calls signInWithOtp() or resend() during /admin checks or retries'
  );
  const apiAllFiles = collectFiles(apiDir, ['.ts']).map((f) => fs.readFileSync(f, 'utf8'));
  assert(
    apiAllFiles.every((c) => !c.includes('signInWithOtp') && !c.includes('.resend(')),
    'Backend /api handlers never dispatch OTP emails'
  );

  const authContextSrc = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.tsx'), 'utf8');
  assert(
    authContextSrc.includes('supabase.auth.getSession()') &&
      authContextSrc.includes('checkOtpRateLimit') &&
      authContextSrc.includes('recordOtpRequest') &&
      authContextSrc.includes('recordOtpRateLimitHit'),
    'AuthContext enforces active-session guard and persistent OTP rate-limiting'
  );

  // Simulate admin session check + 401/403 retry + refresh -> verify 0 OTP emails dispatched
  let otpEmailsSent = 0;
  const mockSessionFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/otp') || url.includes('/magiclink') || url.includes('/resend')) {
      otpEmailsSent += 1;
    }
    return new Response(JSON.stringify({ msg: 'JWT expired' }), { status: 401 });
  };
  await handleAdminSessionRequest('Bearer expired_tok', {
    ...baseCfg,
    fetchImpl: mockSessionFetch
  });
  await handleAdminSessionRequest('Bearer refreshed_tok', {
    ...baseCfg,
    fetchImpl: mockSessionFetch
  });
  assert(otpEmailsSent === 0, 'Admin session checks and retries send 0 OTP emails');

  // Verify persistent 60s cooldown + 2 emails/hour rolling cap in ApiOptimizationService
  const rlEmail = `ratelimit_${Date.now()}@example.com`;
  const t0 = Date.now();
  assert(apiOptimization.checkOtpRateLimit(rlEmail, 'magiclink', t0).allowed, 'First OTP request allowed');
  apiOptimization.recordOtpRequest(rlEmail, 'magiclink', t0);
  const cooldownBlocked = apiOptimization.checkOtpRateLimit(rlEmail, 'magiclink', t0 + 10_000);
  assert(
    !cooldownBlocked.allowed && cooldownBlocked.reason === 'cooldown',
    'Second OTP request within 60s is blocked by cooldown'
  );
  const secondAfterCooldown = apiOptimization.checkOtpRateLimit(rlEmail, 'magiclink', t0 + 65_000);
  assert(secondAfterCooldown.allowed, 'Second OTP request after 60s cooldown allowed (1/2 hourly quota used)');
  apiOptimization.recordOtpRequest(rlEmail, 'magiclink', t0 + 65_000);
  const thirdHourlyBlocked = apiOptimization.checkOtpRateLimit(rlEmail, 'magiclink', t0 + 135_000);
  assert(
    !thirdHourlyBlocked.allowed && thirdHourlyBlocked.reason === 'hourly_limit' && thirdHourlyBlocked.remainingHourlyQuota === 0,
    'Third OTP request within 1 hour is blocked by 2/hour Supabase Free Plan cap'
  );
  apiOptimization.recordOtpRateLimitHit(`hit_${Date.now()}@example.com`, 'resend', 900_000, t0);

  console.log('All OVELIS Backend RBAC, Admin Modules & Security checks passed! (otpEmailsSent = 0)');
}

runAdminAuthTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
