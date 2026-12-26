import { useEffect, useState } from 'react';

import { loadSupabase } from '../lib/supabaseClient.js';
import { isSupabaseConfigured } from '../lib/supabaseConfig.js';
import { AuthContext } from './useAuth.js';

/**
 * Session state from Supabase Auth. The SDK loads lazily after first
 * paint; sessions persist in localStorage and refresh automatically
 * (supabase-js rotation); the API verifies the access token on
 * every protected request.
 */
export default function AuthProvider({ children }) {
  const [state, setState] = useState({
    user: null,
    session: null,
    loading: isSupabaseConfigured,
  });

  useEffect(() => {
    let mounted = true;
    let subscription;
    (async () => {
      const supabase = await loadSupabase();
      if (!supabase || !mounted) return;
      const { data } = await supabase.auth.getSession();
      if (mounted) {
        setState({ user: data.session?.user ?? null, session: data.session, loading: false });
      }
      subscription = supabase.auth.onAuthStateChange((_event, session) => {
        if (mounted) setState({ user: session?.user ?? null, session, loading: false });
      }).data;
    })();
    return () => {
      mounted = false;
      subscription?.subscription.unsubscribe();
    };
  }, []);

  const value = {
    ...state,
    configured: isSupabaseConfigured,
    signOut: async () => {
      const supabase = await loadSupabase();
      if (supabase) await supabase.auth.signOut();
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
