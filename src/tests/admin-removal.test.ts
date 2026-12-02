/**
 * OVELIS User-Only Conversion & Complete Admin System Removal Verification Suite
 * Ensures all Admin UI, API endpoints, scripts, secrets, routing, and DB teardown
 * are cleanly removed while ordinary user authentication, AI, and finance stay intact.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  getPublicOrAuthSeoConfig,
  resolveAuthRouteFromLocation
} from '../utils/seo';

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(`Admin removal assertion failed: ${message}`);
  }
}

function collectFiles(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'tests') continue;
      results.push(...collectFiles(full, exts));
    } else if (exts.some(ext => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function runAdminRemovalTests() {
  console.log('--- Running OVELIS Complete Admin Removal Verification Suite ---');
  const rootDir = path.resolve(import.meta.dirname, '..', '..');

  // 1. Deleted Admin Frontend, Backend & Script Artifacts
  console.log('1. Verifying all admin frontend, backend, and script files are removed...');
  const removedPaths = [
    'src/components/admin',
    'api/admin',
    'api/_lib/adminAuth.ts',
    'api/_lib/adminData.ts',
    'api/_lib/adminModules.ts',
    'scripts/provision-owner-admin.ts'
  ];
  for (const rel of removedPaths) {
    assert(!fs.existsSync(path.join(rootDir, rel)), `${rel} is completely removed`);
  }

  // 2. Shared User AI & Auth Endpoints Preserved
  console.log('2. Verifying user-facing AI endpoints and core workspace remain intact...');
  for (const rel of ['api/ai', 'api/_lib/aiHandler.ts', 'api/_lib/gemini.ts', 'api/_lib/groq.ts']) {
    assert(fs.existsSync(path.join(rootDir, rel)), `${rel} remains intact`);
  }

  // 3. Frontend Routing, App.tsx & SEO 404 Behavior
  console.log('3. Verifying /admin resolves to 404 not-found and App.tsx has no Admin Console...');
  assert(
    resolveAuthRouteFromLocation({ pathname: '/admin', search: '', hash: '' }) === 'not-found',
    '/admin resolves to not-found'
  );
  assert(
    resolveAuthRouteFromLocation({ pathname: '/admin/users', search: '', hash: '' }) === 'not-found',
    '/admin/* resolves to not-found'
  );
  assert(
    getPublicOrAuthSeoConfig('not-found').robots === 'noindex, nofollow',
    'not-found enforces noindex, nofollow'
  );

  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  assert(!appSrc.includes('AdminAuthGate'), 'App.tsx removes AdminAuthGate');
  assert(!appSrc.includes('ovelis_post_auth_target'), 'App.tsx removes ovelis_post_auth_target');
  assert(!appSrc.includes("authRoute === 'admin'"), 'App.tsx removes /admin route branch');

  const authCtxSrc = fs.readFileSync(path.join(rootDir, 'src/context/AuthContext.tsx'), 'utf8');
  assert(!authCtxSrc.includes('/admin'), 'AuthContext.tsx removes /admin copy');

  // 4. Backend server.ts, vercel.json & .env.example Cleanup
  console.log('4. Verifying server.ts, vercel.json, and .env.example have zero admin config...');
  const serverSrc = fs.readFileSync(path.join(rootDir, 'server.ts'), 'utf8');
  assert(!serverSrc.includes('/api/admin/'), 'server.ts mounts zero /api/admin/* endpoints');
  assert(!serverSrc.includes("'/admin'"), 'server.ts removes /admin from KNOWN_SPA_PATHS');
  assert(!serverSrc.includes('adminAuth') && !serverSrc.includes('adminData') && !serverSrc.includes('adminModules'), 'server.ts removes all admin lib imports');
  assert(serverSrc.includes('/api/ai/assistant'), 'server.ts preserves /api/ai/* endpoints');

  const vercelRaw = fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8');
  const vercelJson = JSON.parse(vercelRaw);
  assert(!vercelJson.functions?.['api/admin/*.ts'], 'vercel.json removes api/admin/*.ts function config');
  assert(!vercelRaw.includes('/api/admin/'), 'vercel.json removes /api/admin/* headers');
  assert(!vercelRaw.includes('"/admin"'), 'vercel.json removes /admin rewrite');

  const envExample = fs.readFileSync(path.join(rootDir, '.env.example'), 'utf8');
  assert(!envExample.includes('SUPABASE_SERVICE_ROLE_KEY'), '.env.example removes SUPABASE_SERVICE_ROLE_KEY');
  assert(!envExample.includes('ADMIN_'), '.env.example contains zero ADMIN_* variables');
  assert(
    envExample.includes('SUPABASE_URL=') &&
      envExample.includes('SUPABASE_ANON_KEY=') &&
      envExample.includes('VITE_SUPABASE_URL=') &&
      envExample.includes('VITE_SUPABASE_ANON_KEY='),
    '.env.example preserves ordinary server/client Supabase config'
  );

  // 5. Static Scan Across src/ and api/
  console.log('5. Running static scan across src/ and api/ for leftover admin symbols/service_role...');
  for (const filePath of collectFiles(path.join(rootDir, 'src'), ['.ts', '.tsx'])) {
    const rel = path.relative(rootDir, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    assert(!/service_role|SUPABASE_SERVICE_ROLE/i.test(content), `Zero service_role in ${rel}`);
    assert(!/\b(AdminAuthGate|AdminConsole|is_ovelis_admin|get_my_admin_status|super_admin)\b/.test(content), `Zero admin symbols in ${rel}`);
  }
  for (const filePath of collectFiles(path.join(rootDir, 'api'), ['.ts'])) {
    const rel = path.relative(rootDir, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    assert(!/service_role|SUPABASE_SERVICE_ROLE/i.test(content), `Zero service_role in ${rel}`);
    assert(!/\b(adminAuth|adminData|adminModules|is_ovelis_admin)\b/.test(content), `Zero admin modules in ${rel}`);
  }

  // 6. Rollback-Aware Migration Safety Checks
  console.log('6. Verifying 20261202_remove_admin_system.sql teardown order and user-data preservation...');
  const cleanupSql = fs.readFileSync(
    path.join(rootDir, 'supabase/migrations/20261202_remove_admin_system.sql'),
    'utf8'
  );
  assert(
    cleanupSql.includes("raw_app_meta_data, '{}'::jsonb) - 'role'") &&
      cleanupSql.includes("muhammedmusthafalinkdin@gmail.com") &&
      !cleanupSql.includes('DELETE FROM auth.users'),
    'Cleanup migration removes only app_metadata.role for owner and never deletes auth.users'
  );
  assert(
    cleanupSql.indexOf('DROP TABLE IF EXISTS public.support_ticket_messages;') <
      cleanupSql.indexOf('DROP TABLE IF EXISTS public.support_tickets;') &&
      cleanupSql.indexOf('DROP TABLE IF EXISTS public.user_subscriptions;') <
        cleanupSql.indexOf('DROP TABLE IF EXISTS public.subscription_plans;'),
    'Cleanup migration drops child tables before parent tables'
  );
  for (const userTbl of ['profiles', 'expenses', 'incomes', 'notes', 'goals', 'savings_goals', 'attendance_records']) {
    assert(
      !new RegExp(`DROP\\s+TABLE[^;]*${userTbl}`, 'i').test(cleanupSql),
      `Cleanup migration never drops user table ${userTbl}`
    );
  }
  assert(
    cleanupSql.includes('DROP FUNCTION IF EXISTS public.is_ovelis_admin();') &&
      cleanupSql.includes('DROP FUNCTION IF EXISTS public.admin_get_dashboard_overview(INTEGER);') &&
      cleanupSql.includes('DROP FUNCTION IF EXISTS public.admin_list_users(TEXT, INTEGER, INTEGER);') &&
      cleanupSql.includes('relrowsecurity'),
    'Cleanup migration removes all admin SECURITY DEFINER RPCs and verifies RLS remains enabled on user tables'
  );

  console.log('ALL ADMIN REMOVAL & USER-ONLY CONVERSION CHECKS PASSED!');
}

runAdminRemovalTests();
