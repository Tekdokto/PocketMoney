import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from './db.js';
import { ApiError } from './errors.js';
import type { InvitableRole } from './roles.js';

/** An invitation can be opened and accepted for 14 days after it was sent. */
export const INVITATION_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;

export interface Invitation {
  id: string;
  accountId: string;
  accountName: string;
  email: string;
  role: InvitableRole;
  senderEmail: string;
  sentAt: Date;
  status: 'pending' | 'accepted' | 'cancelled';
}

export const newInvitationToken = (): string => randomBytes(32).toString('base64url');

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export const normaliseEmail = (email: string): string => email.trim().toLowerCase();

export const expiresAt = (sentAt: Date): Date => new Date(sentAt.getTime() + INVITATION_LIFETIME_MS);

export const isExpired = (invitation: Pick<Invitation, 'sentAt'>, now: Date): boolean =>
  now.getTime() > expiresAt(invitation.sentAt).getTime();

export const invitationNotFound = () => new ApiError(404, 'invitation_not_found', 'This invitation does not exist.');
export const invitationExpired = () =>
  new ApiError(410, 'invitation_expired', 'This invitation has expired. Ask the account owner for a new one.');
export const invitationUsed = () => new ApiError(410, 'invitation_used', 'This invitation has already been used.');
export const invitationCancelled = () =>
  new ApiError(410, 'invitation_cancelled', 'This invitation is no longer valid. Ask the account owner for a new one.');
export const invitationForAnotherEmail = () =>
  new ApiError(403, 'invitation_email_mismatch', 'This invitation was sent to a different email address.');
export const alreadyMember = () =>
  new ApiError(409, 'already_member', 'That email address already belongs to a member of this account.');

export async function emailBelongsToMember(db: Queryable, accountId: string, email: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM memberships m JOIN people p ON p.id = m.person_id
     WHERE m.account_id = $1 AND lower(p.email) = $2`,
    [accountId, normaliseEmail(email)],
  );
  return rows.length > 0;
}

export async function insertInvitation(
  db: Queryable,
  input: { accountId: string; email: string; role: InvitableRole; tokenHash: string; senderId: string; sentAt: Date },
): Promise<{ id: string }> {
  const [row] = await db.query<{ id: string }>(
    `INSERT INTO invitations (account_id, email, role, token_hash, sender_id, sent_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [input.accountId, normaliseEmail(input.email), input.role, input.tokenHash, input.senderId, input.sentAt],
  );
  return row!;
}

/** The invitation behind a token, on a live account, or null. */
export async function findInvitationByToken(db: Queryable, token: string): Promise<Invitation | null> {
  const [row] = await db.query<{
    id: string;
    account_id: string;
    account_name: string;
    email: string;
    role: InvitableRole;
    sender_email: string;
    sent_at: Date | string;
    status: 'pending' | 'accepted' | 'cancelled';
  }>(
    `SELECT i.id, i.account_id, a.name AS account_name, i.email, i.role, p.email AS sender_email, i.sent_at, i.status
     FROM invitations i
     JOIN accounts a ON a.id = i.account_id
     JOIN people p ON p.id = i.sender_id
     WHERE i.token_hash = $1 AND a.archived_at IS NULL`,
    [hashToken(token)],
  );
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    email: row.email,
    role: row.role,
    senderEmail: row.sender_email,
    sentAt: new Date(row.sent_at),
    status: row.status,
  };
}

/** Marks a pending invitation used. False when another request used it first. */
export async function markAccepted(db: Queryable, invitationId: string, personId: string, at: Date): Promise<boolean> {
  const rows = await db.query(
    `UPDATE invitations SET status = 'accepted', accepted_by = $2, accepted_at = $3
     WHERE id = $1 AND status = 'pending' RETURNING id`,
    [invitationId, personId, at],
  );
  return rows.length > 0;
}

/** The invitation an unexpired, unused token names, or the error that refuses it. */
export function assertOpen(invitation: Invitation | null, now: Date): Invitation {
  if (!invitation) throw invitationNotFound();
  if (invitation.status === 'cancelled') throw invitationCancelled();
  if (invitation.status !== 'pending') throw invitationUsed();
  if (isExpired(invitation, now)) throw invitationExpired();
  return invitation;
}

export async function deleteInvitation(db: Queryable, invitationId: string): Promise<void> {
  await db.query('DELETE FROM invitations WHERE id = $1', [invitationId]);
}

/**
 * Cancels the account's pending invitations to an email address, so a person
 * who joined, left or was removed cannot use a leftover link to get back in.
 */
export async function cancelPendingInvitations(db: Queryable, accountId: string, email: string): Promise<void> {
  await db.query(
    `UPDATE invitations SET status = 'cancelled'
     WHERE account_id = $1 AND email = $2 AND status = 'pending'`,
    [accountId, normaliseEmail(email)],
  );
}
