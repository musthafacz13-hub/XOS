/**
 * Server-side CLI script to assign trusted app_metadata.role = "super_admin"
 * and register muhammedmusthafalinkdin@gmail.com in public.admin_users
 * via the Supabase Auth Admin API (requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY).
 *
 * Usage:
 *   npx tsx scripts/provision-owner-admin.ts
 */
import 'dotenv/config';
import { syncOwnerAdminViaAuthAdminApi } from '../api/_lib/adminAuth.js';

async function main() {
  const result = await syncOwnerAdminViaAuthAdminApi();
  if (result.status !== 200) {
    console.error('Owner admin provisioning failed:', result.status, result.body);
    process.exit(1);
  }
  console.log('Owner admin provisioned cleanly:', result.body);
}

main().catch((err) => {
  console.error('Unexpected provisioning error:', err);
  process.exit(1);
});
