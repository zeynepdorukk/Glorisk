/**
 * Approval workflow business logic. The transition table mirrors the
 * database trigger in the core migration; keeping the same rules in
 * the service means behaviour is identical with any repository
 * backend (memory now, Postgres later).
 */

import type { ActionKind, ActionRecord, ActionStatus, Repositories } from '../../db/types.js';
import { notFound, notImplemented, unprocessable } from '../../errors.js';

export const TRANSITIONS: Record<ActionStatus, readonly ActionStatus[]> = {
  draft: ['pending_approval', 'cancelled'],
  pending_approval: ['approved', 'rejected', 'cancelled'],
  approved: ['executing', 'cancelled'],
  executing: ['executed', 'failed'],
  rejected: [],
  executed: [],
  failed: [],
  cancelled: [],
};

export function assertTransition(from: ActionStatus, to: ActionStatus): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw unprocessable(`Invalid action transition ${from} -> ${to}`, {
      from,
      to,
      allowed: TRANSITIONS[from],
    });
  }
}

async function audit(repos: Repositories, actorUserId: string | null, orgId: string, action: string, entityId: string) {
  await repos.audit.append({ orgId, actorUserId, action, entityType: 'actions', entityId });
}

export async function createAction(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  input: { kind: ActionKind; payload?: Record<string, unknown>; productId?: string | null; listingId?: string | null },
) {
  if (input.productId) {
    const product = await repos.catalog.getProduct(orgId, input.productId);
    if (!product) throw notFound('Product');
  }
  if (input.listingId) {
    const listing = await repos.catalog.getListing(orgId, input.listingId);
    if (!listing) throw notFound('Listing');
  }
  const action = await repos.actions.create({
    orgId,
    createdBy: actorUserId,
    kind: input.kind,
    status: 'draft',
    productId: input.productId ?? null,
    listingId: input.listingId ?? null,
    payload: input.payload ?? {},
    resultPayload: {},
    decidedBy: null,
    decidedAt: null,
    executedAt: null,
  });
  await audit(repos, actorUserId, orgId, 'action.created', action.id);
  return action;
}

async function getOr404(repos: Repositories, orgId: string, actionId: string): Promise<ActionRecord> {
  const action = await repos.actions.get(orgId, actionId);
  if (!action) throw notFound('Action');
  return action;
}

async function transition(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  actionId: string,
  to: ActionStatus,
  patch: Partial<ActionRecord> = {},
) {
  const action = await getOr404(repos, orgId, actionId);
  assertTransition(action.status, to);
  const updated = await repos.actions.update(orgId, actionId, { ...patch, status: to });
  if (!updated) throw notFound('Action');
  await audit(repos, actorUserId, orgId, `action.${to}`, action.id);
  return updated;
}

export async function submitAction(repos: Repositories, actorUserId: string, orgId: string, actionId: string) {
  return transition(repos, actorUserId, orgId, actionId, 'pending_approval');
}

export async function decideAction(
  repos: Repositories,
  actorUserId: string,
  orgId: string,
  actionId: string,
  decision: 'approved' | 'rejected',
) {
  return transition(repos, actorUserId, orgId, actionId, decision, {
    decidedBy: actorUserId,
    decidedAt: new Date().toISOString(),
  });
}

/**
 * Execution is connector-dependent: record-only kinds complete here;
 * marketplace kinds stay `approved` and fail honestly with 501 until
 * their connector exists (Phase 3), instead of pretending to execute.
 */
const RECORD_ONLY_KINDS: ActionKind[] = ['supplier_note', 'custom'];

export async function executeAction(repos: Repositories, actorUserId: string, orgId: string, actionId: string) {
  const action = await getOr404(repos, orgId, actionId);
  assertTransition(action.status, 'executing');
  if (!RECORD_ONLY_KINDS.includes(action.kind)) {
    throw notImplemented(`Connector execution for '${action.kind}' actions is not available in this build yet`, {
      error: 'connector_not_available',
      kind: action.kind,
    });
  }
  const executing = await transition(repos, actorUserId, orgId, actionId, 'executing');
  const executed = await transition(repos, actorUserId, orgId, actionId, 'executed', {
    executedAt: new Date().toISOString(),
    resultPayload: { executor: 'api', note: 'Record-only action completed via API' },
  });
  return executed ?? executing;
}
