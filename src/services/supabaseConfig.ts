/**
 * Lightweight Supabase environment configuration without importing @supabase/supabase-js.
 * Keeps the public landing bundle free of the Supabase runtime until auth or session hydration is needed.
 */

const rawUrl =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL) ||
  (typeof process !== 'undefined' ? process.env?.VITE_SUPABASE_URL : '') ||
  '';
const rawAnonKey =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY) ||
  (typeof process !== 'undefined' ? process.env?.VITE_SUPABASE_ANON_KEY : '') ||
  '';

export function isValidSupabaseUrl(value: string): boolean {
  if (!value || value.includes('your-project-ref')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      Boolean(parsed.hostname) &&
      parsed.hostname !== 'placeholder.supabase.co'
    );
  } catch {
    return false;
  }
}

export const isSupabaseConfigured = Boolean(
  rawUrl &&
    rawAnonKey &&
    !rawAnonKey.includes('your-anon-public-key') &&
    isValidSupabaseUrl(rawUrl)
);

export const supabaseUrl = isSupabaseConfigured
  ? rawUrl.replace(/\/+$/, '')
  : 'https://placeholder.supabase.co';
export const supabaseAnonKey = isSupabaseConfigured
  ? rawAnonKey
  : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.placeholder';
