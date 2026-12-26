import { createContext, useContext } from 'react';

import { isSupabaseConfigured } from '../lib/supabaseConfig.js';

export const AuthContext = createContext({
  user: null,
  session: null,
  loading: isSupabaseConfigured,
  configured: isSupabaseConfigured,
  signOut: async () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}
