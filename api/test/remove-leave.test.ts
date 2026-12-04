import { describe, expect, it } from 'vitest';
import { createAccountWithOwner, upsertPerson } from '../src/memberships.js';
import { type Person, type TestContext, setup } from './helpers.js';

const ACCOUNT_NAME = 'Okonkwo holiday fund';

async function roleOf(ctx: TestContext, accountId: string, personId: string) {
  const [row] = await ctx.db.query<{ role: string }>(
    'SELECT role FROM memberships WHERE account_id = $1 AND person_id = $2',
    [accountId, personId],
  );
  return row?.role ?? null;
}

async function memberRows(ctx: TestContext, accountId: string) {
  const rows = await ctx.db.query<{ person_id: string; role: string }>(
    'SELECT person_id, role FROM memberships WHERE account_id = $1 ORDER BY person_id',
    [accountId],
  );
  return rows;
}

async function owners(ctx: TestContext, accountId: string) {
  return ctx.db.query<{ person_id: string }>(
    `SELECT person_id FROM memberships WHERE account_id = $1 AND role = 'owner'`,
    [accountId],
  );
}

function remove(ctx: TestContext, accountId: string, caller: Person, target: Person) {
  return ctx.app.inject({
    method: 'DELETE',
    url: `/accounts/${accountId}/members/${target.personId}`,
    headers: ctx.auth(caller),
  });
}

function leave(ctx: TestContext, accountId: string, caller: Person) {
  return ctx.app.inject({ method: 'POST', url: `/accounts/${accountId}/leave`, headers: ctx.auth(caller) });
}

function readAccount(ctx: TestContext, accountId: string, caller: Person) {
  return ctx.app.inject({ method: 'GET', url: `/accounts/${accountId}`, headers: ctx.auth(caller) });
}

/** A second account, owned by someone else, that `member` also belongs to. */
async function secondAccountFor(ctx: TestContext, member: Person) {
  const otherOwner = ctx.person('other-owner');
  await upsertPerson(ctx.db, otherOwner.personId, otherOwner.email);
  const other = await createAccountWithOwner(ctx.db, {
    name: 'School trip pot',
    purposeType: 'family',
    ownerId: otherOwner.personId,
  });
  await ctx.addMember(other.id, member, 'viewer');
  return other;
}

/** Every account-scoped request a former member might try with their old token. */
async function expectNoAccountData(ctx: TestContext, accountId: string, former: Person, someone: Person) {
  const requests = [
    { method: 'GET' as const, url: `/accounts/${accountId}` },
    { method: 'GET' as const, url: `/accounts/${accountId}/members` },
    {
      method: 'PATCH' as const,
      url: `/accounts/${accountId}/members/${someone.personId}`,
      payload: { role: 'viewer' },
    },
    {
      method: 'POST' as const,
      url: `/accounts/${accountId}/invitations`,
      payload: { email: 'new.person@example.com', role: 'viewer' },
    },
    { method: 'DELETE' as const, url: `/accounts/${accountId}/members/${someone.personId}` },
    { method: 'POST' as const, url: `/accounts/${accountId}/leave` },
    { method: 'DELETE' as const, url: `/accounts/${accountId}` },
  ];
  for (const req of requests) {
    const res = await ctx.app.inject({ ...req, headers: ctx.auth(former) });
    expect(res.statusCode, `${req.method} ${req.url}`).toBe(404);
    expect(res.json().error.code, `${req.method} ${req.url}`).toBe('account_not_found');
    expect(res.body).not.toContain(ACCOUNT_NAME);
    expect(res.body).not.toContain(someone.email);
  }
}

describe('the owner removes a member', () => {
  it('[AC-MEM-003.1] the owner removes the sharing adult and their access ends', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    expect((await readAccount(ctx, account.id, sharingAdult)).statusCode).toBe(200);

    const res = await remove(ctx, account.id, owner, sharingAdult);

    expect(res.statusCode).toBe(204);
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBeNull();
    const read = await readAccount(ctx, account.id, sharingAdult);
    expect(read.statusCode).toBe(404);
    expect(read.json().error.code).toBe('account_not_found');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('viewer');
  });

  it('[AC-MEM-003.1] the owner removes the viewer and their access ends', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    expect((await readAccount(ctx, account.id, viewer)).statusCode).toBe(200);

    const res = await remove(ctx, account.id, owner, viewer);

    expect(res.statusCode).toBe(204);
    expect(await roleOf(ctx, account.id, viewer.personId)).toBeNull();
    const read = await readAccount(ctx, account.id, viewer);
    expect(read.statusCode).toBe(404);
    expect(read.json().error.code).toBe('account_not_found');
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('sharing_adult');
  });

  it('[AC-MEM-003.1] the removed member no longer appears in the member list', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);

    expect((await remove(ctx, account.id, owner, viewer)).statusCode).toBe(204);

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/accounts/${account.id}/members`,
      headers: ctx.auth(owner),
    });
    expect(list.statusCode).toBe(200);
    const ids = (list.json().members as { personId: string }[]).map((m) => m.personId);
    expect(ids).toEqual(expect.arrayContaining([owner.personId, sharingAdult.personId]));
    expect(ids).not.toContain(viewer.personId);
  });

  it('[AC-MEM-003.2] the owner cannot remove themself', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount(ACCOUNT_NAME);
    const before = await memberRows(ctx, account.id);

    const res = await remove(ctx, account.id, owner, owner);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('owner_cannot_be_removed');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
    expect(await memberRows(ctx, account.id)).toEqual(before);
    expect((await readAccount(ctx, account.id, owner)).statusCode).toBe(200);
  });

  it('[AC-MEM-003.3] a sharing adult cannot remove the viewer', async () => {
    const ctx = await setup();
    const { account, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    const before = await memberRows(ctx, account.id);

    const res = await remove(ctx, account.id, sharingAdult, viewer);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('viewer');
    expect(await memberRows(ctx, account.id)).toEqual(before);
  });

  it('[AC-MEM-003.3] a viewer cannot remove the sharing adult', async () => {
    const ctx = await setup();
    const { account, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    const before = await memberRows(ctx, account.id);

    const res = await remove(ctx, account.id, viewer, sharingAdult);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('sharing_adult');
    expect(await memberRows(ctx, account.id)).toEqual(before);
  });

  it('[AC-MEM-003.3] a viewer cannot remove the owner', async () => {
    const ctx = await setup();
    const { account, owner, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    const before = await memberRows(ctx, account.id);

    const res = await remove(ctx, account.id, viewer, owner);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
    expect(await memberRows(ctx, account.id)).toEqual(before);
  });

  it('[AC-MEM-002.3] a sharing adult cannot remove a member', async () => {
    const ctx = await setup();
    const { account, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);

    const res = await remove(ctx, account.id, sharingAdult, viewer);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('viewer');
    expect((await readAccount(ctx, account.id, viewer)).statusCode).toBe(200);
  });
});

describe('a member leaves an account', () => {
  it('[AC-MEM-003.4] a sharing adult leaves and loses access', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);

    const res = await leave(ctx, account.id, sharingAdult);

    expect(res.statusCode).toBe(204);
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBeNull();
    const read = await readAccount(ctx, account.id, sharingAdult);
    expect(read.statusCode).toBe(404);
    expect(read.json().error.code).toBe('account_not_found');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('viewer');
    expect((await readAccount(ctx, account.id, owner)).statusCode).toBe(200);
    expect((await readAccount(ctx, account.id, viewer)).statusCode).toBe(200);
  });

  it('[AC-MEM-003.4] a viewer leaves and loses access', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);

    const res = await leave(ctx, account.id, viewer);

    expect(res.statusCode).toBe(204);
    expect(await roleOf(ctx, account.id, viewer.personId)).toBeNull();
    const read = await readAccount(ctx, account.id, viewer);
    expect(read.statusCode).toBe(404);
    expect(read.json().error.code).toBe('account_not_found');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('sharing_adult');
    expect((await readAccount(ctx, account.id, owner)).statusCode).toBe(200);
    expect((await readAccount(ctx, account.id, sharingAdult)).statusCode).toBe(200);
  });

  it('[AC-MEM-003.5] the owner cannot leave the account', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount(ACCOUNT_NAME);
    const before = await memberRows(ctx, account.id);

    const res = await leave(ctx, account.id, owner);

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('owner_cannot_leave');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(await owners(ctx, account.id)).toEqual([{ person_id: owner.personId }]);
    expect(await memberRows(ctx, account.id)).toEqual(before);
    const read = await readAccount(ctx, account.id, owner);
    expect(read.statusCode).toBe(200);
    expect(read.json().account.role).toBe('owner');
  });
});

describe('no account data after access ends', () => {
  it('[AC-MEM-003.6] a removed member gets no data of the account with their old token', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    const other = await secondAccountFor(ctx, sharingAdult);

    const before = await ctx.app.inject({ method: 'GET', url: '/accounts', headers: ctx.auth(sharingAdult) });
    expect((before.json().accounts as { id: string }[]).map((a) => a.id)).toEqual(
      expect.arrayContaining([account.id, other.id]),
    );
    expect((await readAccount(ctx, account.id, sharingAdult)).statusCode).toBe(200);

    expect((await remove(ctx, account.id, owner, sharingAdult)).statusCode).toBe(204);

    await expectNoAccountData(ctx, account.id, sharingAdult, viewer);
    const list = await ctx.app.inject({ method: 'GET', url: '/accounts', headers: ctx.auth(sharingAdult) });
    expect(list.statusCode).toBe(200);
    const ids = (list.json().accounts as { id: string }[]).map((a) => a.id);
    expect(ids).toEqual([other.id]);
    expect(list.body).not.toContain(ACCOUNT_NAME);

    // Nothing the former member tried changed the account.
    expect(await roleOf(ctx, account.id, viewer.personId)).toBe('viewer');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(ctx.sent).toHaveLength(0);
    expect((await readAccount(ctx, account.id, owner)).statusCode).toBe(200);
  });

  it('[AC-MEM-003.6] a member who left gets no data of the account with their old token', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount(ACCOUNT_NAME);
    const other = await secondAccountFor(ctx, viewer);
    expect((await readAccount(ctx, account.id, viewer)).statusCode).toBe(200);

    expect((await leave(ctx, account.id, viewer)).statusCode).toBe(204);

    await expectNoAccountData(ctx, account.id, viewer, sharingAdult);
    const list = await ctx.app.inject({ method: 'GET', url: '/accounts', headers: ctx.auth(viewer) });
    expect(list.statusCode).toBe(200);
    const ids = (list.json().accounts as { id: string }[]).map((a) => a.id);
    expect(ids).toEqual([other.id]);
    expect(list.body).not.toContain(ACCOUNT_NAME);

    expect(await roleOf(ctx, account.id, sharingAdult.personId)).toBe('sharing_adult');
    expect(await roleOf(ctx, account.id, owner.personId)).toBe('owner');
    expect(ctx.sent).toHaveLength(0);
    expect((await readAccount(ctx, account.id, owner)).statusCode).toBe(200);
  });
});
