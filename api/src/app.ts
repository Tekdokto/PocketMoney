import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { registerAccess } from './access.js';
import type { Authenticator } from './auth.js';
import type { Db } from './db.js';
import type { EmailSender } from './email.js';
import { ApiError } from './errors.js';
import { accountRoutes } from './routes/accounts.js';
import { invitationRoutes } from './routes/invitations.js';
import { memberRoutes } from './routes/members.js';

export interface AppDeps {
  db: Db;
  authenticator: Authenticator;
  email: EmailSender;
  /** The web app's origin; links in emails point here. */
  appBaseUrl: string;
  now: () => Date;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  app.setErrorHandler((err: FastifyError, _request, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }
    if (err.validation) {
      return reply.status(400).send({ error: { code: 'invalid_request', message: err.message } });
    }
    reply.log.error(err);
    return reply.status(500).send({ error: { code: 'internal_error', message: 'Something went wrong.' } });
  });

  registerAccess(app, deps);
  await app.register(accountRoutes(deps));
  await app.register(memberRoutes(deps));
  await app.register(invitationRoutes(deps));
  return app;
}
