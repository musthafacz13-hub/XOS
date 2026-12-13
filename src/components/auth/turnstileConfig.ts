/**
 * Cloudflare Turnstile site-key configuration without importing widget UI or icon dependencies.
 */

export function getTurnstileSiteKey(): string {
  const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  const raw =
    viteEnv?.VITE_TURNSTILE_SITE_KEY ??
    (typeof process !== 'undefined' ? process.env?.VITE_TURNSTILE_SITE_KEY : undefined) ??
    '';
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isTurnstileEnabled(): boolean {
  return getTurnstileSiteKey().length > 0;
}
