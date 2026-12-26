import { slugify } from '../../db/memory.js';
import type { OrgRole, Repositories } from '../../db/types.js';
import { conflict, notFound } from '../../errors.js';

/** Business logic for organizations and memberships (no HTTP here). */

export async function createOrganization(repos: Repositories, actorUserId: string, name: string) {
  const base = slugify(name);
  let slug = base;
  let suffix = 2;
  while (await repos.orgs.getOrgBySlug(slug)) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  const org = await repos.orgs.createOrg({ name, slug });
  await repos.orgs.addMembership({ orgId: org.id, userId: actorUserId, role: 'owner' });
  await repos.audit.append({
    orgId: org.id,
    actorUserId,
    action: 'organization.created',
    entityType: 'organizations',
    entityId: org.id,
  });
  return org;
}

export async function addMember(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  input: { userId: string; role: OrgRole },
) {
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

async function assertNotLastOwner(repos: Repositories, orgId: string, userId: string, nextRole: OrgRole | null) {
  const current = await repos.orgs.findMembership(orgId, userId);
  if (!current) throw notFound('Membership');
  if (current.role === 'owner' && nextRole !== 'owner' && (await repos.orgs.countOwners(orgId)) <= 1) {
    throw conflict('This organization must keep at least one owner');
  }
  return current;
}

export async function updateMemberRole(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  userId: string,
  role: OrgRole,
) {
  await assertNotLastOwner(repos, orgId, userId, role);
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

export async function removeMember(repos: Repositories, actorUserId: string, orgId: string, userId: string) {
  await assertNotLastOwner(repos, orgId, userId, null);
  const removed = await repos.orgs.removeMembership(orgId, userId);
  if (!removed) throw notFound('Membership');
  await repos.audit.append({
    orgId,
    actorUserId,
    action: 'membership.removed',
    entityType: 'memberships',
    entityId: userId,
  });
}
