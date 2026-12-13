/**
 * Supabase Client Configuration for XOS
 * Handles authentication, user session persistence, and API boundaries.
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { apiOptimization } from './apiClient';
import {
  isSupabaseConfigured,
  isValidSupabaseUrl,
  supabaseAnonKey,
  supabaseUrl
} from './supabaseConfig';

export { isSupabaseConfigured, isValidSupabaseUrl, supabaseAnonKey, supabaseUrl };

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
