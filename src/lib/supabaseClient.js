import { isSupabaseConfigured } from './supabaseConfig.js';

/**
 * Lazily created browser Supabase client (anon key only — safe to
 * ship; Postgres RLS is the security boundary). The SDK chunk is
 * fetched dynamically so the public explorer's first paint never
 * pays for auth code. The service-role key must never appear here.
 */
let clientPromise = null;

export async function loadSupabase() {
  if (!isSupabaseConfigured) return null;
  if (!clientPromise) {
    clientPromise = import('@supabase/supabase-js').then(({ createClient }) =>
      createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      }),
    );
  }
  return clientPromise;
}

export { isSupabaseConfigured };
