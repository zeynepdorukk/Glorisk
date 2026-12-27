import { slugify } from '../../db/memory.js';
import type { Invitation, OrgRole, Repositories } from '../../db/types.js';
import { conflict, forbidden, notFound, unprocessable } from '../../errors.js';

export type PublicInvitation = Omit<Invitation, 'tokenHash'>;

export function toPublicInvitation(invitation: Invitation): PublicInvitation {
  const { tokenHash: _hash, ...safe } = invitation;
  return safe;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/**
 * Creates an invitation. The raw token is returned exactly once (the
 * caller delivers it by email in production; until then admins share
 * it manually) — only its SHA-256 hash is stored.
 */
export async function createInvitation(
  repos: Repositories,
  actorUserId: string,
  actorRole: OrgRole,
  orgId: string,
  input: { email: string; role: OrgRole },
) {
  assertCanManageOwnerRole(actorRole, input.role);
  const email = input.email.trim().toLowerCase();
  const pending = await repos.invitations.findPendingByEmail(orgId, email);
  if (pending) throw conflict('A pending invitation already exists for this email');
  const token = generateToken();
  const invitation = await repos.invitations.create({
    orgId,
    email,
    role: input.role,
    tokenHash: await sha256Hex(token),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    invitedBy: actorUserId,
  });
  await repos.audit.append({
    orgId,
    actorUserId,
    action: 'invitation.created',
    entityType: 'invitations',
    entityId: invitation.id,
  });
  return { invitation: toPublicInvitation(invitation), token };
}

export async function revokeInvitation(repos: Repositories, actorUserId: string, orgId: string, invitationId: string) {
  const removed = await repos.invitations.delete(orgId, invitationId);
  if (!removed) throw notFound('Invitation');
  await repos.audit.append({
    orgId,
    actorUserId,
    action: 'invitation.revoked',
    entityType: 'invitations',
    entityId: invitationId,
  });
}

/**
 * Accepts an invitation: verifies hash, expiry and that the
 * authenticated email matches the invited email, then atomically
 * stamps acceptance and creates the membership.
 */
export async function acceptInvitation(
  repos: Repositories,
  principal: { userId: string; email?: string },
  token: string,
) {
  const invitation = await repos.invitations.findByTokenHash(await sha256Hex(token));
  if (!invitation || invitation.acceptedAt) {
    throw unprocessable('Invalid or already-used invitation token');
  }
  if (Date.parse(invitation.expiresAt) < Date.now()) {
    throw unprocessable('Invitation has expired');
  }
  if (!principal.email || principal.email.toLowerCase() !== invitation.email.toLowerCase()) {
    throw forbidden('This invitation was issued for a different email address');
  }
  const existing = await repos.orgs.findMembership(invitation.orgId, principal.userId);
  if (existing) throw conflict('You are already a member of this organization');
  const accepted = await repos.invitations.acceptInvitation(invitation.id, principal.userId);
  await repos.audit.append({
    orgId: invitation.orgId,
    actorUserId: principal.userId,
    action: 'invitation.accepted',
    entityType: 'invitations',
    entityId: invitation.id,
  });
  return accepted;
}

/** Business logic for organizations and memberships (no HTTP here). */

export async function createOrganization(repos: Repositories, actorUserId: string, name: string) {
  const base = slugify(name);
  let slug = base;
  let suffix = 2;
  while (await repos.orgs.getOrgBySlug(slug)) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  const org = await repos.orgs.createOrgWithOwner({ name, slug }, actorUserId);
  await repos.audit.append({
    orgId: org.id,
    actorUserId,
    action: 'organization.created',
    entityType: 'organizations',
    entityId: org.id,
  });
  return org;
}

/** Admins manage roles up to their own; only owners may grant or touch owner. */
function assertCanManageOwnerRole(actorRole: OrgRole, ...targetRoles: (OrgRole | null | undefined)[]) {
  if (actorRole !== 'owner' && targetRoles.includes('owner')) {
    throw forbidden('Only an organization owner can grant, change or remove the owner role');
  }
}

export async function addMember(
  repos: Repositories,
  actorUserId: string,
  actorRole: OrgRole,
  orgId: string,
  input: { userId: string; role: OrgRole },
) {
  assertCanManageOwnerRole(actorRole, input.role);
  const existing = await repos.orgs.findMembership(orgId, input.userId);
  if (existing) throw conflict('User is already a member of this organization');
  const membership = await repos.orgs.addMembership({ orgId, ...input });
  await repos.audit.append({
    orgId,
    actorUserId,
    action: 'membership.added',
    entityType: 'memberships',
    entityId: membership.userId,
  });
  return membership;
}

async function findMembershipOr404(repos: Repositories, orgId: string, userId: string) {
  const current = await repos.orgs.findMembership(orgId, userId);
  if (!current) throw notFound('Membership');
  return current;
}

async function assertNotLastOwner(
  repos: Repositories,
  orgId: string,
  current: { role: OrgRole },
  nextRole: OrgRole | null,
) {
  if (current.role === 'owner' && nextRole !== 'owner' && (await repos.orgs.countOwners(orgId)) <= 1) {
    throw conflict('This organization must keep at least one owner');
  }
}

export async function updateMemberRole(
  repos: Repositories,
  actorUserId: string,
  actorRole: OrgRole,
  orgId: string,
  userId: string,
  role: OrgRole,
) {
  const current = await findMembershipOr404(repos, orgId, userId);
  assertCanManageOwnerRole(actorRole, current.role, role);
  await assertNotLastOwner(repos, orgId, current, role);
  const updated = await repos.orgs.updateMembershipRole(orgId, userId, role);
  if (!updated) throw notFound('Membership');
  await repos.audit.append({
    orgId,
    actorUserId,
    action: 'membership.role_changed',
    entityType: 'memberships',
    entityId: userId,
  });
  return updated;
}

export async function removeMember(
  repos: Repositories,
  actorUserId: string,
  actorRole: OrgRole,
  orgId: string,
  userId: string,
) {
  return repos.transaction(async (txRepos) => {
    const current = await findMembershipOr404(txRepos, orgId, userId);
    assertCanManageOwnerRole(actorRole, current.role);
    await assertNotLastOwner(txRepos, orgId, current, null);
    // Write the audit row before removing a self-leaving member: the
    // audit-insert policy requires the actor to still belong to the org.
    await txRepos.audit.append({
      orgId,
      actorUserId,
      action: 'membership.removed',
      entityType: 'memberships',
      entityId: userId,
    });
    const removed = await txRepos.orgs.removeMembership(orgId, userId);
    if (!removed) throw notFound('Membership');
  });
}
