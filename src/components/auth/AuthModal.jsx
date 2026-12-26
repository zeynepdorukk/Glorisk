import { useEffect, useState } from 'react';

import { useI18n } from '../../i18n.jsx';
import { loadSupabase } from '../../lib/supabaseClient.js';
import { isSupabaseConfigured } from '../../lib/supabaseConfig.js';
import { Button } from '../ui/button.jsx';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog.jsx';
import { Input } from '../ui/input.jsx';
import { Label } from '../ui/label.jsx';

const MODES = ['login', 'register', 'recover', 'update'];

/**
 * Sign-in / registration / password-recovery dialog. All credential
 * operations go through Supabase Auth; sessions persist via
 * supabase-js (localStorage + automatic token refresh) and the API
 * verifies the access token on every protected request.
 */
export default function AuthModal({ open, initialMode = 'login', onClose, onSuccess }) {
  const { copy } = useI18n();
  const [mode, setMode] = useState(MODES.includes(initialMode) ? initialMode : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(MODES.includes(initialMode) ? initialMode : 'login');
      setError('');
      setNotice('');
    }
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    let unsubscribe;
    (async () => {
      const client = await loadSupabase();
      if (!client || cancelled) return;
      const { data: subscription } = client.auth.onAuthStateChange((event) => {
        if (event === 'PASSWORD_RECOVERY') setMode('update');
      });
      unsubscribe = () => subscription.subscription.unsubscribe();
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [open]);

  const redirectTo = (view) => `${window.location.origin}${window.location.pathname}?view=${view}`;

  const run = async (handler) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await handler();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.auth.loginTitle);
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = () =>
    run(async () => {
      const { error: authError } = await (await loadSupabase()).auth.signInWithPassword({ email, password });
      if (authError) throw authError;
      onSuccess?.();
    });

  const handleRegister = () =>
    run(async () => {
      const { data, error: authError } = await (await loadSupabase()).auth.signUp({
        email,
        password,
        options: { emailRedirectTo: redirectTo('app') },
      });
      if (authError) throw authError;
      if (data.session) onSuccess?.();
      else setNotice(copy.auth.checkEmail);
    });

  const handleRecover = () =>
    run(async () => {
      const { error: authError } = await (await loadSupabase()).auth.resetPasswordForEmail(email, {
        redirectTo: redirectTo('recover'),
      });
      if (authError) throw authError;
      setNotice(copy.auth.resetSent);
    });

  const handleUpdatePassword = () =>
    run(async () => {
      const { error: authError } = await (await loadSupabase()).auth.updateUser({ password });
      if (authError) throw authError;
      setNotice(copy.auth.passwordUpdated);
      onSuccess?.();
    });

  const handleGoogle = () =>
    run(async () => {
      const { error: authError } = await (await loadSupabase()).auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: redirectTo('app') },
      });
      if (authError) throw authError;
    });

  const titles = {
    login: [copy.auth.loginTitle, copy.auth.loginSub],
    register: [copy.auth.registerTitle, copy.auth.registerSub],
    recover: [copy.auth.recoverTitle, copy.auth.recoverSub],
    update: [copy.auth.updatePasswordTitle, copy.auth.recoverSub],
  };
  const [title, subtitle] = titles[mode];

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose?.(); }}>
      <DialogContent closeLabel={copy.auth.close} className="w-full max-w-md p-0">
        <DialogHeader className="border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          <p className="text-[12px] text-muted-foreground">{subtitle}</p>
        </DialogHeader>

        {!isSupabaseConfigured ? (
          <div className="space-y-2 px-5 py-5">
            <p className="text-sm font-medium text-foreground">{copy.auth.notConfigured}</p>
            <p className="text-[12px] leading-relaxed text-muted-foreground">{copy.auth.notConfiguredSub}</p>
          </div>
        ) : (
          <form
            className="space-y-4 px-5 py-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (mode === 'login') handleLogin();
              else if (mode === 'register') handleRegister();
              else if (mode === 'recover') handleRecover();
              else handleUpdatePassword();
            }}
          >
            {mode !== 'update' && (
              <div className="space-y-1.5">
                <Label htmlFor="auth-email">{copy.auth.email}</Label>
                <Input id="auth-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
            )}
            {mode === 'recover' ? null : (
              <div className="space-y-1.5">
                <Label htmlFor="auth-password">{mode === 'update' ? copy.auth.newPassword : copy.auth.password}</Label>
                <Input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === 'register' || mode === 'update' ? 'new-password' : 'current-password'}
                  required
                  minLength={mode === 'login' ? undefined : 6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            )}

            {error && (
              <p role="alert" className="border-l-2 border-rose-500/70 pl-3 text-[12px] leading-relaxed text-rose-300">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="border-l-2 border-emerald-500/70 pl-3 text-[12px] leading-relaxed text-muted-foreground">
                {notice}
              </p>
            )}

            <Button type="submit" className="w-full" disabled={busy}>
              {mode === 'login' && copy.auth.signIn}
              {mode === 'register' && copy.auth.createAccount}
              {mode === 'recover' && copy.auth.sendReset}
              {mode === 'update' && copy.auth.updatePassword}
            </Button>

            {mode === 'login' && (
              <>
                <div className="flex items-center gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  {copy.auth.orContinueWith}
                  <span className="h-px flex-1 bg-border" />
                </div>
                <Button type="button" variant="outline" className="w-full border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40" onClick={handleGoogle} disabled={busy}>
                  {copy.auth.continueGoogle}
                </Button>
              </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              {mode === 'login' && (
                <>
                  <button type="button" className="text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground" onClick={() => { setMode('register'); setError(''); }}>
                    {copy.auth.noAccount}
                  </button>
                  <button type="button" className="text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground" onClick={() => { setMode('recover'); setError(''); }}>
                    {copy.auth.forgotPassword}
                  </button>
                </>
              )}
              {mode === 'register' && (
                <button type="button" className="text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground" onClick={() => { setMode('login'); setError(''); }}>
                  {copy.auth.haveAccount}
                </button>
              )}
              {(mode === 'recover' || mode === 'update') && (
                <button type="button" className="text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground" onClick={() => { setMode('login'); setError(''); }}>
                  {copy.auth.backToLogin}
                </button>
              )}
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
