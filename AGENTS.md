# OVELIS Engineering Rules

## Mandatory Automatic Release Announcement Workflow

Whenever a future development task adds a new feature, improves an existing feature, fixes a bug, removes functionality, or ships a security update in OVELIS, you **must** automatically prepare a corresponding release announcement in the same task without requiring the user to ask separately.

### Required Steps for Every Change Task

1. **Prepare the announcement in `releases/announcements.json`** alongside your code changes:
   - Assign a unique `releaseKey` (e.g., `YYYY-MM-DD-short-slug`).
   - Write a concise, user-friendly `title` (1–160 characters) and `description` (1–2500 characters) free of internal implementation jargon.
   - Set `updateType` to one of:
     - `Feature Added`
     - `Feature Improved`
     - `Bug Fixed`
     - `Feature Removed`
     - `Security Update`
   - Include helpful `changelogDetails` summarizing user-visible changes.
   - Determine the next sequential version (`V1`, `V2`, `V3`...) from existing release history (`releases/announcements.json` and `public.app_updates`). **Never** duplicate or overwrite an existing `versionNumber`.
2. **Validate the manifest**:
   - Run `npx tsx scripts/publish-release-announcement.ts --validate` (and the test suite) to ensure schema validity, length limits, and version uniqueness.
3. **Publish strictly server-side after verification**:
   - Only publish to `public.app_updates` after implementation, typecheck, lint, tests, production build, and live deployment are verified.
   - Never publish unfinished, failing, or undeployed work.
   - Execute publishing **only** through the trusted server-side workflow (`scripts/publish-release-announcement.ts --publish --release-key=<key> --verified-deployment`) backed by `public.xos_save_app_update` and `public.app_update_publishers`.
4. **Draft fallback when deployment or publisher credentials are unavailable**:
   - If the current environment cannot verify live deployment or lacks authorized publisher execution access, keep `status: "draft"` in `releases/announcements.json` and explicitly inform the user that publishing remains pending. Never claim an announcement was published when it is still a draft.

### Strict Security Boundaries

- **No client-side publishing**: Never add manual publishing UI, startup auto-publish hooks, or write RPCs to the user-facing Inbox or frontend services.
- **No credential exposure**: Never store publisher passwords, tokens, or privileged database keys in client code, `api/`, `.env.example`, or committed files.
- **Reuse existing schema**: Use `public.app_updates`, `public.app_update_reads`, `public.app_update_publishers`, and their existing RLS policies and `SECURITY DEFINER` RPCs.
