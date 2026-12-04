import { PGlite } from '@electric-sql/pglite';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Identity } from '../src/auth.js';
import { type Db, migrate } from '../src/db.js';
import type { EmailMessage } from '../src/email.js';
import { type Account, createAccountWithOwner, addMember, upsertPerson } from '../src/memberships.js';
import type { Role } from '../src/roles.js';

/** A Db over an in-memory PostgreSQL (PGlite), fresh for each call. */
export async function testDb(): Promise<Db> {
  const pg = new PGlite();
  const run = async <T>(q: { query: PGlite['query']; exec: PGlite['exec'] }, sql: string, params: unknown[] = []) => {
    if (params.length === 0) {
      const results = await q.exec(sql);
      return (results.at(-1)?.rows ?? []) as T[];
    }
    return (await q.query<T>(sql, params)).rows;
  };
  return {
    query: <T>(sql: string, params?: unknown[]) => run<T>(pg, sql, params),
    transaction: (fn) =>
      pg.transaction((tx) => fn({ query: <T>(sql: string, params?: unknown[]) => run<T>(tx, sql, params) })),
  };
}

export interface Person extends Identity {
  token: string;
}

export interface TestContext {
  db: Db;
  app: FastifyInstance;
  /** Every email the API sent, oldest first. */
  sent: EmailMessage[];
  /** While true, every email send fails. */
  email: { failing: boolean };
  /** The clock the API reads; tests move it. */
  clock: { now: Date };
  person(name: string): Person;
  /** An account with an owner, a sharing adult and a viewer already members of it. */
  seedAccount(name?: string): Promise<{ account: Account; owner: Person; sharingAdult: Person; viewer: Person }>;
  addMember(accountId: string, person: Person, role: Role): Promise<boolean>;
  auth(person: Person): { authorization: string };
}

export const APP_BASE_URL = 'https://app.pocketpurse.test';

export async function setup(): Promise<TestContext> {
  const db = await testDb();
  await migrate(db);
  const sent: EmailMessage[] = [];
  const email = { failing: false };
  const clock = { now: new Date('2026-12-04T12:00:00Z') };
  const people = new Map<string, Person>();

  const app = await buildApp({
    db,
    authenticator: {
      async authenticate(token) {
        const person = people.get(token);
        return person ? { personId: person.personId, email: person.email, emailVerified: person.emailVerified } : null;
      },
    },
    email: {
      send: async (message) => {
        if (email.failing) throw new Error('Email service unavailable');
        sent.push(message);
      },
    },
    appBaseUrl: APP_BASE_URL,
    now: () => clock.now,
  });

  let counter = 0;
  const person = (name: string): Person => {
    counter += 1;
    const p = { personId: `sub-${name}-${counter}`, email: `${name}.${counter}@example.com`, token: `token-${name}-${counter}`, emailVerified: true };
    people.set(p.token, p);
    return p;
  };

  const ctx: TestContext = {
    db,
    app,
    sent,
    email,
    clock,
    person,
    async addMember(accountId, member, role) {
      await upsertPerson(db, member.personId, member.email);
      return addMember(db, accountId, member.personId, role);
    },
    async seedAccount(name = 'Family savings') {
      const owner = person('owner');
      const sharingAdult = person('sharer');
      const viewer = person('viewer');
      await upsertPerson(db, owner.personId, owner.email);
      const account = await createAccountWithOwner(db, { name, purposeType: 'family', ownerId: owner.personId });
      await ctx.addMember(account.id, sharingAdult, 'sharing_adult');
      await ctx.addMember(account.id, viewer, 'viewer');
      return { account, owner, sharingAdult, viewer };
    },
    auth: (p) => ({ authorization: `Bearer ${p.token}` }),
  };
  return ctx;
}
