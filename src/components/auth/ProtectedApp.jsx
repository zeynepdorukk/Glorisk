import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Calculator, FileText, Loader2, LogOut, Map as MapIcon } from 'lucide-react';

import { useAuth } from '../../auth/useAuth.js';
import { useI18n } from '../../i18n.jsx';
import { apiRequest } from '../../lib/apiClient.js';
import Logo from '../Logo.jsx';
import { Button } from '../ui/button.jsx';
import { Input } from '../ui/input.jsx';
import { Label } from '../ui/label.jsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select.jsx';

const ACTIVE_ORG_KEY = 'glorisk-active-org';

/**
 * Protected application layout (replaces the explorer while open).
 * The server is the authority: memberships, roles and invitations
 * come from /v1/me and org endpoints with the session token attached;
 * the stored active-org choice is only a display preference.
 */
export default function ProtectedApp({ onClose, onSignIn, onOpenMarket, onOpenSimulator, onOpenReport }) {
  const { copy, locale } = useI18n();
  const { user, loading: authLoading, configured, signOut } = useAuth();
  const [profileLoading, setProfileLoading] = useState(false);
  const [error, setError] = useState('');
  const [memberships, setMemberships] = useState([]);
  const [activeOrgId, setActiveOrgId] = useState(() => {
    try {
      return window.localStorage.getItem(ACTIVE_ORG_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [members, setMembers] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [orgName, setOrgName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('analyst');
  const [inviteToken, setInviteToken] = useState(null);
  const [acceptToken, setAcceptToken] = useState('');
  const [busy, setBusy] = useState(false);

  const activeMembership = useMemo(
    () => memberships.find((m) => m.orgId === activeOrgId) ?? memberships[0] ?? null,
    [memberships, activeOrgId],
  );
  const activeRole = activeMembership?.role ?? null;
  const canInvite = activeRole === 'owner' || activeRole === 'admin';

  const loadProfile = useCallback(async () => {
    if (!user) return;
    setProfileLoading(true);
    setError('');
    try {
      const data = await apiRequest('/v1/me');
      setMemberships(data.memberships ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.account.title);
    } finally {
      setProfileLoading(false);
    }
  }, [user, copy.account.title]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    if (activeMembership && activeOrgId !== activeMembership.orgId) {
      setActiveOrgId(activeMembership.orgId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberships]);

  useEffect(() => {
    try {
      if (activeOrgId) window.localStorage.setItem(ACTIVE_ORG_KEY, activeOrgId);
    } catch {
      // storage unavailable; switching still works for this session
    }
  }, [activeOrgId]);

  const activeOrgIdResolved = activeMembership?.orgId ?? null;
  useEffect(() => {
    if (!user || !activeOrgIdResolved) return undefined;
    let cancelled = false;
    const orgId = activeOrgIdResolved;
    (async () => {
      try {
        const membersRes = await apiRequest(`/v1/orgs/${orgId}/members`);
        if (!cancelled) setMembers(membersRes.members ?? []);
      } catch {
        if (!cancelled) setMembers([]);
      }
      if (canInvite) {
        try {
          const invitesRes = await apiRequest(`/v1/orgs/${orgId}/invitations`);
          if (!cancelled) setInvitations(invitesRes.invitations ?? []);
        } catch {
          if (!cancelled) setInvitations([]);
        }
      } else {
        setInvitations([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, activeOrgIdResolved, canInvite]);

  const run = async (handler) => {
    setBusy(true);
    setError('');
    try {
      await handler();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.account.title);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrg = () =>
    run(async () => {
      const data = await apiRequest('/v1/orgs', { method: 'POST', body: { name: orgName.trim() } });
      setOrgName('');
      await loadProfile();
      if (data.org?.id) setActiveOrgId(data.org.id);
    });

  const handleInvite = () =>
    run(async () => {
      const data = await apiRequest(`/v1/orgs/${activeMembership.orgId}/invitations`, {
        method: 'POST',
        body: { email: inviteEmail.trim(), role: inviteRole },
      });
      setInviteToken({ token: data.token, email: inviteEmail.trim() });
      setInviteEmail('');
      const invitesRes = await apiRequest(`/v1/orgs/${activeMembership.orgId}/invitations`);
      setInvitations(invitesRes.invitations ?? []);
    });

  const handleRevoke = (invitationId) =>
    run(async () => {
      await apiRequest(`/v1/orgs/${activeMembership.orgId}/invitations/${invitationId}`, { method: 'DELETE' });
      const invitesRes = await apiRequest(`/v1/orgs/${activeMembership.orgId}/invitations`);
      setInvitations(invitesRes.invitations ?? []);
    });

  const handleAccept = () =>
    run(async () => {
      const data = await apiRequest('/v1/invitations/accept', {
        method: 'POST',
        body: { token: acceptToken.trim() },
      });
      setAcceptToken('');
      await loadProfile();
      if (data.membership?.orgId) setActiveOrgId(data.membership.orgId);
    });

  const handleSignOut = async () => {
    await signOut();
    onClose?.();
  };

  if (!configured) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-xl border border-border p-6">
          <p className="text-sm font-medium text-foreground">{copy.auth.notConfigured}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{copy.auth.notConfiguredSub}</p>
          <Button className="mt-4" onClick={onClose}>
            {copy.account.explorer}
          </Button>
        </div>
      </div>
    );
  }

  if (authLoading || (user && profileLoading && memberships.length === 0)) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
        <Loader2 className="animate-spin" size={24} aria-hidden="true" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-xl border border-border p-6 text-center">
          <p className="text-base font-semibold text-foreground">{copy.account.title}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{copy.account.signInRequired}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button onClick={onSignIn}>{copy.app.signIn}</Button>
            <Button variant="outline" onClick={onClose} className="border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40">
              {copy.account.explorer}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const roleLabel = (role) => copy.account.roles[role] ?? role;

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex h-14 shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 sm:px-5">
        <div className="flex items-center gap-2.5">
          <Logo size={22} />
          <span className="text-[15px] font-semibold tracking-tight">Glorisk</span>
        </div>
        {memberships.length > 1 && (
          <Select value={activeMembership?.orgId ?? ''} onValueChange={setActiveOrgId}>
            <SelectTrigger className="w-48" aria-label={copy.account.activeOrg}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {memberships.map((m) => (
                <SelectItem key={m.orgId} value={m.orgId}>
                  {m.orgName ?? m.orgId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <nav className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={onClose} className="gap-1.5">
            <MapIcon className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{copy.account.explorer}</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenMarket} className="gap-1.5">
            <BarChart3 className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{copy.app.marketAnalysis}</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenSimulator} className="gap-1.5">
            <Calculator className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{copy.simulator.short}</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenReport} className="gap-1.5">
            <FileText className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{copy.report.short}</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={handleSignOut} className="gap-1.5 text-muted-foreground hover:text-foreground">
            <LogOut className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{copy.account.signOut}</span>
          </Button>
        </nav>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-5 py-8">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{copy.account.title}</h1>
            <p className="mt-1 text-[13px] text-muted-foreground">{copy.account.subtitle(user.email ?? '')}</p>
          </div>

          {error && (
            <p role="alert" className="border-l-2 border-rose-500/70 pl-3 text-[12px] leading-relaxed text-rose-300">
              {error}
            </p>
          )}

          <section className="rounded-xl border border-border p-5">
            <h2 className="text-[13px] font-semibold">{copy.account.yourOrgs}</h2>
            {memberships.length === 0 ? (
              <p className="mt-2 text-[12px] text-muted-foreground">{copy.account.noOrgsYet}</p>
            ) : (
              <ul className="mt-3 divide-y divide-border/70">
                {memberships.map((m) => (
                  <li key={m.orgId}>
                    <button
                      type="button"
                      onClick={() => setActiveOrgId(m.orgId)}
                      className={`flex w-full items-center justify-between gap-3 px-1 py-2.5 text-left transition hover:bg-muted/40 ${m.orgId === activeMembership?.orgId ? 'text-foreground' : 'text-foreground/80'}`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{m.orgName ?? m.orgId}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">{m.slug ?? ''}</span>
                      </span>
                      <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                        {roleLabel(m.role)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (orgName.trim()) handleCreateOrg();
              }}
            >
              <div className="min-w-52 flex-1 space-y-1.5">
                <Label htmlFor="org-name">{copy.account.orgName}</Label>
                <Input id="org-name" value={orgName} onChange={(e) => setOrgName(e.target.value)} />
              </div>
              <Button type="submit" disabled={busy || !orgName.trim()}>
                {copy.account.createOrg}
              </Button>
            </form>
          </section>

          <section className="rounded-xl border border-border p-5">
            <h2 className="text-[13px] font-semibold">{copy.account.acceptTitle}</h2>
            <form
              className="mt-3 flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (acceptToken.trim()) handleAccept();
              }}
            >
              <div className="min-w-52 flex-1 space-y-1.5">
                <Label htmlFor="accept-token">{copy.account.acceptTitle}</Label>
                <Input id="accept-token" value={acceptToken} onChange={(e) => setAcceptToken(e.target.value)} placeholder={copy.account.acceptTokenPlaceholder} className="font-mono text-xs" />
              </div>
              <Button type="submit" variant="outline" disabled={busy || !acceptToken.trim()} className="border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40">
                {copy.account.acceptInvite}
              </Button>
            </form>
          </section>

          {activeMembership && (
            <>
              <section className="rounded-xl border border-border p-5">
                <h2 className="text-[13px] font-semibold">{copy.account.membersTitle}</h2>
                <ul className="mt-3 divide-y divide-border/70">
                  {members.map((member) => (
                    <li key={member.userId} className="flex items-center justify-between gap-3 py-2 text-[12px]">
                      <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{member.userId}</span>
                      <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                        {roleLabel(member.role)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              {canInvite && (
                <section className="rounded-xl border border-border p-5">
                  <h2 className="text-[13px] font-semibold">{copy.account.inviteTitle}</h2>
                  <form
                    className="mt-3 flex flex-wrap items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (inviteEmail.trim()) handleInvite();
                    }}
                  >
                    <div className="min-w-52 flex-1 space-y-1.5">
                      <Label htmlFor="invite-email">{copy.account.inviteEmail}</Label>
                      <Input id="invite-email" type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label>{copy.account.inviteRole}</Label>
                      <Select value={inviteRole} onValueChange={setInviteRole}>
                        <SelectTrigger className="w-40" aria-label={copy.account.inviteRole}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(copy.account.roles).filter(([role]) => role !== 'owner').map(([role, label]) => (
                            <SelectItem key={role} value={role}>{label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button type="submit" disabled={busy || !inviteEmail.trim()}>
                      {copy.account.inviteSend}
                    </Button>
                  </form>

                  {inviteToken && (
                    <div className="mt-4 rounded-lg border border-border bg-muted/30 p-3">
                      <p className="text-[11px] font-medium text-foreground">{copy.account.inviteTokenTitle} — {inviteToken.email}</p>
                      <p className="mt-1 break-all font-mono text-[11px] text-muted-foreground">{inviteToken.token}</p>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{copy.account.inviteTokenNote}</p>
                      <Button size="sm" variant="ghost" className="mt-1 text-muted-foreground hover:text-foreground" onClick={() => setInviteToken(null)}>
                        {copy.auth.close}
                      </Button>
                    </div>
                  )}

                  <h3 className="mt-5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.account.pendingInvites}</h3>
                  {invitations.filter((i) => !i.acceptedAt).length === 0 ? (
                    <p className="mt-2 text-[12px] text-muted-foreground">{copy.account.noInvites}</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-border/70">
                      {invitations.filter((i) => !i.acceptedAt).map((inv) => (
                        <li key={inv.id} className="flex items-center justify-between gap-3 py-2 text-[12px]">
                          <span className="min-w-0">
                            <span className="block truncate text-foreground/90">{inv.email}</span>
                            <span className="block text-[11px] text-muted-foreground">
                              {roleLabel(inv.role)} · {copy.account.expires(new Date(inv.expiresAt).toLocaleDateString(locale))}
                            </span>
                          </span>
                          <Button size="sm" variant="ghost" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => handleRevoke(inv.id)} disabled={busy}>
                            {copy.account.revoke}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </>
          )}

          <section className="rounded-xl border border-border p-5">
            <h2 className="text-[13px] font-semibold">{copy.account.accountTitle}</h2>
            <dl className="mt-3 space-y-1.5 text-[12px]">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{copy.auth.email}</dt>
                <dd className="truncate text-foreground">{user.email ?? '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{copy.account.userId}</dt>
                <dd className="truncate font-mono text-[11px] text-muted-foreground">{user.id}</dd>
              </div>
            </dl>
            <Button variant="outline" onClick={handleSignOut} className="mt-4 gap-1.5 border-border bg-transparent hover:bg-muted/40 dark:bg-transparent dark:hover:bg-muted/40">
              <LogOut className="size-3.5" aria-hidden="true" />
              {copy.account.signOut}
            </Button>
          </section>
        </div>
      </main>
    </div>
  );
}
