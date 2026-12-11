/**
 * Supabase Client Configuration for XOS
 * Handles authentication, user session persistence, and API boundaries.
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { apiOptimization } from './apiClient';

const rawUrl = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL) || (typeof process !== 'undefined' ? process.env?.VITE_SUPABASE_URL : '') || '';
const rawAnonKey = (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_ANON_KEY) || (typeof process !== 'undefined' ? process.env?.VITE_SUPABASE_ANON_KEY : '') || '';

function isValidSupabaseUrl(value: string): boolean {
  if (!value || value.includes('your-project-ref')) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && parsed.hostname !== 'placeholder.supabase.co';
  } catch {
    return false;
  }
}

// Clean validation checking if real credentials are provided
export const isSupabaseConfigured = Boolean(
  rawUrl &&
  rawAnonKey &&
  !rawAnonKey.includes('your-anon-public-key') &&
  isValidSupabaseUrl(rawUrl)
);

// Fallback placeholder credentials so createClient never throws an unhandled exception at boot time
export const supabaseUrl = isSupabaseConfigured ? rawUrl.replace(/\/+$/, '') : 'https://placeholder.supabase.co';
export const supabaseAnonKey = isSupabaseConfigured ? rawAnonKey : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.placeholder';

export const supabase: SupabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    storageKey: 'xos_auth_session'
  },
  global: {
    fetch: apiOptimization.createOptimizedFetch(12000, 45000)
  }
});
