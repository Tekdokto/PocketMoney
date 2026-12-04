import type { FastifyPluginAsync } from 'fastify';
import { requireIdentity } from '../access.js';
import type { AppDeps } from '../app.js';
import { accountNotFound } from '../errors.js';
import { archiveAccount, getAccount, listAccountsFor } from '../memberships.js';

interface AccountParams {
  accountId: string;
}

export const accountRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    /** Every live account the caller belongs to, with their role on each. */
    app.get('/accounts', async (request) => {
      const identity = requireIdentity(request);
      return { accounts: await listAccountsFor(deps.db, identity.personId) };
    });

    /** One account, with the caller's role so each client can shape its screen. */
    app.get<{ Params: AccountParams }>(
      '/accounts/:accountId',
      { config: { access: 'member' } },
      async (request) => {
        const account = await getAccount(deps.db, request.params.accountId);
        if (!account) throw accountNotFound();
        return { account: { ...account, role: request.role } };
      },
    );

    /**
     * Deletes the account for every member. Purpose Accounts owns what a delete
     * does beyond archiving; this route holds the owner-only check.
     */
    app.delete<{ Params: AccountParams }>(
      '/accounts/:accountId',
      { config: { access: 'deleteAccount' } },
      async (request, reply) => {
        await archiveAccount(deps.db, request.params.accountId, deps.now());
        return reply.status(204).send();
      },
    );
  };
