import { describe, expect, it } from 'vitest';
import { createAccountWithOwner, upsertPerson } from '../src/memberships.js';
import { type TestContext, setup } from './helpers.js';

async function owners(ctx: TestContext, accountId: string) {
  return ctx.db.query<{ person_id: string }>(
    `SELECT person_id FROM memberships WHERE account_id = $1 AND role = 'owner'`,
    [accountId],
  );
}

async function roleOf(ctx: TestContext, accountId: string, personId: string) {
  const [row] = await ctx.db.query<{ role: string }>(
    'SELECT role FROM memberships WHERE account_id = $1 AND person_id = $2',
    [accountId, personId],
  );
  return row?.role ?? null;
}

describe('one owner per account', () => {
  it('[AC-MEM-002.1] creating an account writes exactly one owner membership', async () => {
    const ctx = await setup();
    const owner = ctx.person('owner');
    await upsertPerson(ctx.db, owner.personId, owner.email);
    const account = await createAccountWithOwner(ctx.db, { name: 'Holiday', purposeType: 'family', ownerId: owner.personId });

    const rows = await ctx.db.query<{ person_id: string; role: string }>(
      'SELECT person_id, role FROM memberships WHERE account_id = $1',
      [account.id],
    );
    expect(rows).toEqual([{ person_id: owner.personId, role: 'owner' }]);
  });

  it('[AC-MEM-002.1] a second owner row on an account fails in the database', async () => {
    const ctx = await setup();
    const { account } = await ctx.seedAccount();
    const other = ctx.person('other');
    await upsertPerson(ctx.db, other.personId, other.email);

    await expect(
      ctx.db.query(`INSERT INTO memberships (account_id, person_id, role) VALUES ($1, $2, 'owner')`, [
        account.id,
        other.personId,
      ]),
    ).rejects.toThrow();
    expect(await owners(ctx, account.id)).toHaveLength(1);
  });

  it('[AC-MEM-002.1] deleting the owner row while the account exists fails in the database', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();

    await expect(
      ctx.db.query('DELETE FROM memberships WHERE account_id = $1 AND person_id = $2', [account.id, owner.personId]),
    ).rejects.toThrow();
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
  });

  it('[AC-MEM-002.1] changing the owner row to another role fails in the database', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();

    await expect(
      ctx.db.query(`UPDATE memberships SET role = 'viewer' WHERE account_id = $1 AND person_id = $2`, [
        account.id,
        owner.personId,
      ]),
    ).rejects.toThrow();
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
  });

  it('[AC-MEM-002.1] promoting another member to owner fails in the database', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult } = await ctx.seedAccount();

    await expect(
      ctx.db.query(`UPDATE memberships SET role = 'owner' WHERE account_id = $1 AND person_id = $2`, [
        account.id,
        sharingAdult.personId,
      ]),
    ).rejects.toThrow();
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('sharing_adult');
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
  });

  it('[AC-MEM-002.1] the owner cannot make another member an owner through the API', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult } = await ctx.seedAccount();

    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/accounts/${account.id}/members/${sharingAdult.personId}`,
      headers: ctx.auth(owner),
      payload: { role: 'owner' },
    });

    expect(res.statusCode).toBe(400);
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('sharing_adult');
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
  });

  it("[AC-MEM-002.1] the owner cannot change their own owner role through the API", async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();

    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/accounts/${account.id}/members/${owner.personId}`,
      headers: ctx.auth(owner),
      payload: { role: 'viewer' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('role_fixed');
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
  });
});

describe('member control is the owner’s alone', () => {
  it("[AC-MEM-002.3] a sharing adult cannot change a member's role", async () => {
    const ctx = await setup();
    const { account, sharingAdult, viewer } = await ctx.seedAccount();

    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/accounts/${account.id}/members/${viewer.personId}`,
      headers: ctx.auth(sharingAdult),
      payload: { role: 'sharing_adult' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('viewer');
  });

  it("[AC-MEM-002.3] the owner may change a member's role", async () => {
    const ctx = await setup();
    const { account, owner, viewer } = await ctx.seedAccount();

    const res = await ctx.app.inject({
      method: 'PATCH',
      url: `/accounts/${account.id}/members/${viewer.personId}`,
      headers: ctx.auth(owner),
      payload: { role: 'sharing_adult' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().member).toMatchObject({ personId: viewer.personId, role: 'sharing_adult' });
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('sharing_adult');
  });

  it('[AC-MEM-002.3] a role change takes effect on the next request with the same token', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult } = await ctx.seedAccount();

    const before = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(sharingAdult) });
    expect(before.json().account.role).toBe('sharing_adult');

    const demote = await ctx.app.inject({
      method: 'PATCH',
      url: `/accounts/${account.id}/members/${sharingAdult.personId}`,
      headers: ctx.auth(owner),
      payload: { role: 'viewer' },
    });
    expect(demote.statusCode).toBe(200);

    const after = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(sharingAdult) });
    expect(after.statusCode).toBe(200);
    expect(after.json().account.role).toBe('viewer');

    const del = await ctx.app.inject({ method: 'DELETE', url: `/accounts/${account.id}`, headers: ctx.auth(sharingAdult) });
    expect(del.statusCode).toBe(403);
    expect(del.json().error.code).toBe('role_forbidden');
  });

  it('[AC-MEM-002.3] a person who is not a member cannot see the account', async () => {
    const ctx = await setup();
    const { account } = await ctx.seedAccount();
    const stranger = ctx.person('stranger');

    const res = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(stranger) });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('account_not_found');
  });
});

describe('account delete is the owner’s alone', () => {
  it('[AC-MEM-002.4] a sharing adult cannot delete the account', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult } = await ctx.seedAccount();

    const res = await ctx.app.inject({ method: 'DELETE', url: `/accounts/${account.id}`, headers: ctx.auth(sharingAdult) });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    const [row] = await ctx.db.query<{ archived_at: Date | null }>('SELECT archived_at FROM accounts WHERE id = $1', [
      account.id,
    ]);
    expect(row?.archived_at).toBeNull();
    const read = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(owner) });
    expect(read.statusCode).toBe(200);
  });

  it('[AC-MEM-002.4] the owner may delete the account', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();

    const res = await ctx.app.inject({ method: 'DELETE', url: `/accounts/${account.id}`, headers: ctx.auth(owner) });
    expect(res.statusCode).toBe(204);

    const read = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(owner) });
    expect(read.statusCode).toBe(404);
  });

  it('[AC-MEM-002.4] a demoted member still cannot delete the account', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult } = await ctx.seedAccount();

    const demote = await ctx.app.inject({
      method: 'PATCH',
      url: `/accounts/${account.id}/members/${sharingAdult.personId}`,
      headers: ctx.auth(owner),
      payload: { role: 'viewer' },
    });
    expect(demote.statusCode).toBe(200);
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('viewer');
    const res = await ctx.app.inject({ method: 'DELETE', url: `/accounts/${account.id}`, headers: ctx.auth(sharingAdult) });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    const read = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(owner) });
    expect(read.statusCode).toBe(200);
  });
});
