import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

// The login lives in sessionStorage, so closing the tab (or the installed app) logs you out.
// Logins saved by older versions in localStorage are removed once.
try {
  for (const k of Object.keys(window.localStorage)) if (k.startsWith('sb-')) window.localStorage.removeItem(k);
} catch {
  // Storage blocked (private mode): nothing to clean.
}

// With missing env vars the app renders a setup screen instead of crashing; the placeholder
// URL is never called.
export const supabase = createClient<Database>(
  supabaseUrl || 'http://localhost:54321',
  supabaseAnonKey || 'missing-anon-key',
  {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      storage: window.sessionStorage,
      autoRefreshToken: true,
      // Accounts are created by the admin; there are no email links to parse.
      detectSessionInUrl: false,
    },
  }
);

// Postgres/PostgREST errors carry a plain message; RPC guards raise user-facing text.
export function errorMessage(error: unknown): string {
  if (!error) return 'Something went wrong';
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return 'Something went wrong';
}
