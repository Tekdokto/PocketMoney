import { describe, expect, it } from 'vitest';
import { APP_BASE_URL, type Person, type TestContext, setup } from './helpers.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The token at the end of the invitation link in an email's text. */
function tokenFrom(text: string): string {
  const match = text.match(new RegExp(`${APP_BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/invitations/(\\S+)`));
  if (!match) throw new Error(`No invitation link in email: ${text}`);
  return decodeURIComponent(match[1]!);
}

async function invite(ctx: TestContext, accountId: string, sender: Person, email: string, role: string) {
  return ctx.app.inject({
    method: 'POST',
    url: `/accounts/${accountId}/invitations`,
    headers: ctx.auth(sender),
    payload: { email, role },
  });
}

/** Invites `email` as the owner and returns the token from the email sent. */
async function inviteAndGetToken(ctx: TestContext, accountId: string, owner: Person, email: string, role: string) {
  const res = await invite(ctx, accountId, owner, email, role);
  expect(res.statusCode).toBe(201);
  return tokenFrom(ctx.sent.at(-1)!.text);
}

async function roleOf(ctx: TestContext, accountId: string, personId: string) {
  const [row] = await ctx.db.query<{ role: string }>(
    'SELECT role FROM memberships WHERE account_id = $1 AND person_id = $2',
    [accountId, personId],
  );
  return row?.role ?? null;
}

async function invitationCount(ctx: TestContext) {
  const rows = await ctx.db.query<{ id: string }>('SELECT id FROM invitations');
  return rows.length;
}

const openInvitation = (ctx: TestContext, token: string) =>
  ctx.app.inject({ method: 'GET', url: `/invitations/${encodeURIComponent(token)}` });

const accept = (ctx: TestContext, token: string, person?: Person) =>
  ctx.app.inject({
    method: 'POST',
    url: `/invitations/${encodeURIComponent(token)}/accept`,
    headers: person ? ctx.auth(person) : {},
  });

describe('the owner invites an adult by email', () => {
  for (const role of ['sharing_adult', 'viewer'] as const) {
    it(`[AC-MEM-001.1] inviting as ${role} sends one email with an invitation link`, async () => {
      const ctx = await setup();
      const { account, owner } = await ctx.seedAccount('Holiday fund');

      const res = await invite(ctx, account.id, owner, 'New.Person@Example.com', role);

      expect(res.statusCode).toBe(201);
      expect(res.json().invitation).toMatchObject({ email: 'new.person@example.com', role });
      expect(ctx.sent).toHaveLength(1);
      expect(ctx.sent[0]!.to).toBe('new.person@example.com');
      expect(ctx.sent[0]!.text).toContain(`${APP_BASE_URL}/invitations/`);
      const token = tokenFrom(ctx.sent[0]!.text);
      expect(token.length).toBeGreaterThan(0);

      const opened = await openInvitation(ctx, token);
      expect(opened.statusCode).toBe(200);
      expect(opened.json().invitation).toMatchObject({
        accountName: 'Holiday fund',
        role,
        email: 'new.person@example.com',
        invitedBy: owner.email,
      });
      expect(await invitationCount(ctx)).toBe(1);
    });
  }

  it('[AC-MEM-001.1] an invalid email address sends nothing', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();

    const res = await invite(ctx, account.id, owner, 'not-an-email', 'viewer');

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_email');
    expect(ctx.sent).toHaveLength(0);
    expect(await invitationCount(ctx)).toBe(0);
  });

  it('[AC-MEM-001.1] an unknown invitation token is not found', async () => {
    const ctx = await setup();

    const res = await openInvitation(ctx, 'no-such-token');

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('invitation_not_found');
  });
});

describe('a signed-in invitee accepts', () => {
  for (const role of ['sharing_adult', 'viewer'] as const) {
    it(`[AC-MEM-001.2] accepting adds the invitee to the account as ${role}`, async () => {
      const ctx = await setup();
      const { account, owner } = await ctx.seedAccount();
      const invitee = ctx.person('invitee');
      const token = await inviteAndGetToken(ctx, account.id, owner, invitee.email, role);

      const res = await accept(ctx, token, invitee);

      expect(res.statusCode).toBe(200);
      expect(res.json().account).toMatchObject({ id: account.id, role });
      expect(await roleOf(ctx, account.id, invitee.personId)).toBe(role);
      const read = await ctx.app.inject({ method: 'GET', url: `/accounts/${account.id}`, headers: ctx.auth(invitee) });
      expect(read.statusCode).toBe(200);
      expect(read.json().account.role).toBe(role);
    });
  }

  it('[AC-MEM-001.2] a used invitation cannot be opened or accepted again', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();
    const invitee = ctx.person('invitee');
    const other = ctx.person('other');
    const token = await inviteAndGetToken(ctx, account.id, owner, invitee.email, 'viewer');
    expect((await accept(ctx, token, invitee)).statusCode).toBe(200);

    const again = await accept(ctx, token, other);
    expect(again.statusCode).toBe(410);
    expect(again.json().error.code).toBe('invitation_used');
    expect(await roleOf(ctx, account.id, other.personId)).toBeNull();

    const opened = await openInvitation(ctx, token);
    expect(opened.statusCode).toBe(410);
    expect(opened.json().error.code).toBe('invitation_used');
  });

  it('[AC-MEM-001.2] accepting without signing in is refused and adds no one', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount();
    const token = await inviteAndGetToken(ctx, account.id, owner, 'someone@example.com', 'viewer');

    const res = await accept(ctx, token);

    expect(res.statusCode).toBe(401);
    const rows = await ctx.db.query('SELECT 1 FROM memberships WHERE account_id = $1', [account.id]);
    expect(rows).toHaveLength(3);
    expect((await openInvitation(ctx, token)).statusCode).toBe(200);
  });
});

describe('an invitation expires 14 days after it was sent', () => {
  const sentAt = new Date('2026-12-04T12:00:00Z');

  async function sentInvitation(role: 'sharing_adult' | 'viewer' = 'viewer') {
    const ctx = await setup();
    ctx.clock.now = sentAt;
    const { account, owner } = await ctx.seedAccount();
    const invitee = ctx.person('invitee');
    const token = await inviteAndGetToken(ctx, account.id, owner, invitee.email, role);
    return { ctx, account, invitee, token };
  }

  it('[AC-MEM-001.5] an invitation opened 13 days later is open and can be accepted', async () => {
    const { ctx, account, invitee, token } = await sentInvitation();
    ctx.clock.now = new Date(sentAt.getTime() + 13 * DAY_MS);

    const opened = await openInvitation(ctx, token);
    expect(opened.statusCode).toBe(200);
    expect(new Date(opened.json().invitation.expiresAt).getTime()).toBe(sentAt.getTime() + 14 * DAY_MS);

    expect((await accept(ctx, token, invitee)).statusCode).toBe(200);
    expect(await roleOf(ctx, account.id, invitee.personId)).toBe('viewer');
  });

  it('[AC-MEM-001.5] an invitation opened exactly 14 days later is still open', async () => {
    const { ctx, account, invitee, token } = await sentInvitation();
    ctx.clock.now = new Date(sentAt.getTime() + 14 * DAY_MS);

    expect((await openInvitation(ctx, token)).statusCode).toBe(200);
    expect((await accept(ctx, token, invitee)).statusCode).toBe(200);
    expect(await roleOf(ctx, account.id, invitee.personId)).toBe('viewer');
  });

  it('[AC-MEM-001.5] an invitation opened more than 14 days later is refused as expired', async () => {
    const { ctx, account, invitee, token } = await sentInvitation('sharing_adult');
    ctx.clock.now = new Date(sentAt.getTime() + 14 * DAY_MS + 1);

    const opened = await openInvitation(ctx, token);
    expect(opened.statusCode).toBe(410);
    expect(opened.json().error.code).toBe('invitation_expired');

    const accepted = await accept(ctx, token, invitee);
    expect(accepted.statusCode).toBe(410);
    expect(accepted.json().error.code).toBe('invitation_expired');
    expect(await roleOf(ctx, account.id, invitee.personId)).toBeNull();
  });

  it('[AC-MEM-001.5] an invitation opened 15 days later is refused as expired', async () => {
    const { ctx, account, invitee, token } = await sentInvitation();
    ctx.clock.now = new Date(sentAt.getTime() + 15 * DAY_MS);

    const opened = await openInvitation(ctx, token);
    expect(opened.statusCode).toBe(410);
    expect(opened.json().error.code).toBe('invitation_expired');

    const accepted = await accept(ctx, token, invitee);
    expect(accepted.statusCode).toBe(410);
    expect(accepted.json().error.code).toBe('invitation_expired');
    expect(await roleOf(ctx, account.id, invitee.personId)).toBeNull();
  });
});

describe('an invitation to an existing member is refused', () => {
  it('[AC-MEM-001.6] inviting the email of a current member is refused and sends nothing', async () => {
    const ctx = await setup();
    const { account, owner, sharingAdult, viewer } = await ctx.seedAccount();

    const emails = [
      sharingAdult.email,
      `  ${sharingAdult.email.toUpperCase()}  `,
      viewer.email,
      owner.email,
      owner.email.toUpperCase(),
    ];
    for (const email of emails) {
      const res = await invite(ctx, account.id, owner, email, 'viewer');
      expect(res.statusCode, email).toBe(409);
      expect(res.json().error.code).toBe('already_member');
    }

    expect(ctx.sent).toHaveLength(0);
    expect(await invitationCount(ctx)).toBe(0);
  });

  it('[AC-MEM-001.6] inviting the email of a member of another account is allowed', async () => {
    const ctx = await setup();
    const { account, owner } = await ctx.seedAccount('First');
    const { viewer: otherViewer } = await ctx.seedAccount('Second');

    const res = await invite(ctx, account.id, owner, otherViewer.email, 'viewer');

    expect(res.statusCode).toBe(201);
    expect(ctx.sent.map((m) => m.to)).toEqual([otherViewer.email]);
  });
});

describe('only the owner may invite', () => {
  it('[AC-MEM-001.7] a sharing adult or a viewer cannot send an invitation', async () => {
    const ctx = await setup();
    const { account, sharingAdult, viewer } = await ctx.seedAccount();

    for (const sender of [sharingAdult, viewer]) {
      const res = await invite(ctx, account.id, sender, 'new.person@example.com', 'viewer');
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('role_forbidden');
    }

    expect(ctx.sent).toHaveLength(0);
    expect(await invitationCount(ctx)).toBe(0);
  });

  it('[AC-MEM-001.7] a person who is not a member cannot send an invitation', async () => {
    const ctx = await setup();
    const { account } = await ctx.seedAccount();
    const stranger = ctx.person('stranger');

    const res = await invite(ctx, account.id, stranger, 'new.person@example.com', 'viewer');

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('account_not_found');
    expect(ctx.sent).toHaveLength(0);
    expect(await invitationCount(ctx)).toBe(0);
  });

  it('[AC-MEM-002.3] a sharing adult cannot invite a member', async () => {
    const ctx = await setup();
    const { account, sharingAdult } = await ctx.seedAccount();

    const res = await invite(ctx, account.id, sharingAdult, 'new.person@example.com', 'sharing_adult');

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('role_forbidden');
    expect(ctx.sent).toHaveLength(0);
    expect(await invitationCount(ctx)).toBe(0);
  });
});

describe('an invitation is for an adult role only', () => {
  for (const role of ['owner', 'child']) {
    it(`[AC-MEM-001.8] an invitation for the ${role} role is refused`, async () => {
      const ctx = await setup();
      const { account, owner } = await ctx.seedAccount();

      const res = await invite(ctx, account.id, owner, 'new.person@example.com', role);

      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('invalid_invitation_role');
      expect(ctx.sent).toHaveLength(0);
      expect(await invitationCount(ctx)).toBe(0);
    });
  }
});
