/**
 * Server-side CLI script to assign trusted app_metadata.role = "super_admin"
 * and register muhammedmusthafalinkdin@gmail.com in public.admin_users
 * via the Supabase Auth Admin API (requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY).
 *
 * Usage:
 *   npx tsx scripts/provision-owner-admin.ts
 */
import 'dotenv/config';
import { OFFICIAL_ADMIN_EMAIL, syncOwnerAdminViaAuthAdminApi } from '../api/_lib/adminAuth.js';

async function main() {
  console.log(`Provisioning OVELIS owner super_admin (${OFFICIAL_ADMIN_EMAIL})...`);
  const result = await syncOwnerAdminViaAuthAdminApi();

  if (result.status !== 200) {
    console.error('Owner admin provisioning failed:', result.status, result.body);
    if (result.status === 503) {
      console.error(
        'Ensure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are exported in the environment before running this script.'
      );
    } else if (result.status === 404) {
      console.error(
        `Sign in once as ${OFFICIAL_ADMIN_EMAIL} in the app so the Supabase Auth account exists, then re-run this script.`
      );
    }
    process.exit(1);
  }

  console.log('Owner admin provisioned cleanly:', result.body);
  if (result.body.emailConfirmed === false) {
    console.warn(
      'Warning: Owner Auth email is not confirmed yet. Confirm the email in Supabase Auth before accessing /admin.'
    );
  }
  console.log(
    'Next step: Refresh your session or sign out and sign back in as the owner account before opening /admin.'
  );
}

main().catch((err) => {
  console.error('Unexpected provisioning error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
