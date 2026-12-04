import type { Db, Queryable } from './db.js';
import type { Role } from './roles.js';

export interface Account {
  id: string;
  name: string;
  purposeType: string;
  customPurposeName: string | null;
  country: string | null;
}

export interface Member {
  personId: string;
  email: string;
  role: Role;
}

interface AccountRow {
  id: string;
  name: string;
  purpose_type: string;
  custom_purpose_name: string | null;
  country: string | null;
}

const toAccount = (row: AccountRow): Account => ({
  id: row.id,
  name: row.name,
  purposeType: row.purpose_type,
  customPurposeName: row.custom_purpose_name,
  country: row.country,
});

export async function upsertPerson(db: Queryable, personId: string, email: string): Promise<void> {
  await db.query(
    `INSERT INTO people (id, email) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email WHERE people.email <> EXCLUDED.email`,
    [personId, email],
  );
}

/** Creates an account and its one owner membership in a single transaction. */
export async function createAccountWithOwner(
  db: Db,
  input: { name: string; purposeType: string; customPurposeName?: string | null; country?: string | null; ownerId: string },
): Promise<Account> {
  return db.transaction(async (tx) => {
    const [row] = await tx.query<AccountRow>(
      `INSERT INTO accounts (name, purpose_type, custom_purpose_name, country)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, purpose_type, custom_purpose_name, country`,
      [input.name, input.purposeType, input.customPurposeName ?? null, input.country ?? null],
    );
    await tx.query(`INSERT INTO memberships (account_id, person_id, role) VALUES ($1, $2, 'owner')`, [
      row!.id,
      input.ownerId,
    ]);
    return toAccount(row!);
  });
}

/**
 * The caller's current role on a live account, read from the database on every
 * call. Null when the person is not a member or the account is archived.
 */
export async function findRole(db: Queryable, accountId: string, personId: string): Promise<Role | null> {
  const [row] = await db.query<{ role: Role }>(
    `SELECT m.role FROM memberships m
     JOIN accounts a ON a.id = m.account_id
     WHERE m.account_id = $1 AND m.person_id = $2 AND a.archived_at IS NULL`,
    [accountId, personId],
  );
  return row?.role ?? null;
}

export async function getAccount(db: Queryable, accountId: string): Promise<Account | null> {
  const [row] = await db.query<AccountRow>(
    `SELECT id, name, purpose_type, custom_purpose_name, country FROM accounts
     WHERE id = $1 AND archived_at IS NULL`,
    [accountId],
  );
  return row ? toAccount(row) : null;
}

export async function listAccountsFor(db: Queryable, personId: string): Promise<(Account & { role: Role })[]> {
  const rows = await db.query<AccountRow & { role: Role }>(
    `SELECT a.id, a.name, a.purpose_type, a.custom_purpose_name, a.country, m.role
     FROM memberships m JOIN accounts a ON a.id = m.account_id
     WHERE m.person_id = $1 AND a.archived_at IS NULL
     ORDER BY a.created_at, a.id`,
    [personId],
  );
  return rows.map((row) => ({ ...toAccount(row), role: row.role }));
}

export async function archiveAccount(db: Queryable, accountId: string, at: Date): Promise<void> {
  await db.query('UPDATE accounts SET archived_at = $2 WHERE id = $1 AND archived_at IS NULL', [accountId, at]);
}

export async function listMembers(db: Queryable, accountId: string): Promise<Member[]> {
  const rows = await db.query<{ person_id: string; email: string; role: Role }>(
    `SELECT m.person_id, p.email, m.role
     FROM memberships m JOIN people p ON p.id = m.person_id
     WHERE m.account_id = $1
     ORDER BY m.created_at, m.person_id`,
    [accountId],
  );
  return rows.map((row) => ({ personId: row.person_id, email: row.email, role: row.role }));
}

/** Adds a member. False when the person is already a member of the account. */
export async function addMember(db: Queryable, accountId: string, personId: string, role: Role): Promise<boolean> {
  const rows = await db.query(
    `INSERT INTO memberships (account_id, person_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (account_id, person_id) DO NOTHING RETURNING person_id`,
    [accountId, personId, role],
  );
  return rows.length > 0;
}

export async function setMemberRole(db: Queryable, accountId: string, personId: string, role: Role): Promise<void> {
  await db.query('UPDATE memberships SET role = $3 WHERE account_id = $1 AND person_id = $2', [
    accountId,
    personId,
    role,
  ]);
}

export async function deleteMembership(db: Queryable, accountId: string, personId: string): Promise<void> {
  await db.query('DELETE FROM memberships WHERE account_id = $1 AND person_id = $2', [accountId, personId]);
}
