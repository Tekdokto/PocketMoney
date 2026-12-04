import type { FastifyInstance, FastifyRequest, RouteOptions } from 'fastify';
import type { Identity } from './auth.js';
import { accountNotFound, roleForbidden, unauthenticated } from './errors.js';
import { findRole, upsertPerson } from './memberships.js';
import { type Action, type Role, roleMay } from './roles.js';
import type { AppDeps } from './app.js';

/**
 * What a route under an account needs from its caller: 'member' for any member
 * of the account, or an action the caller's role must allow.
 */
export type AccountAccess = 'member' | Action;

declare module 'fastify' {
  interface FastifyContextConfig {
    /** True for a route anyone may call without signing in. */
    public?: boolean;
    /** Required on every route under /accounts/:accountId. */
    access?: AccountAccess;
  }
  interface FastifyRequest {
    identity: Identity | null;
    /** The caller's role on the route's account, read fresh for this request. */
    role: Role | null;
  }
}

export const ACCOUNT_ROUTE_PREFIX = '/accounts/:accountId';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAccountRoute(url: string): boolean {
  return url === ACCOUNT_ROUTE_PREFIX || url.startsWith(`${ACCOUNT_ROUTE_PREFIX}/`);
}

export function requireIdentity(request: FastifyRequest): Identity {
  if (!request.identity) throw unauthenticated();
  return request.identity;
}

/**
 * Wires authentication and the account role check into every route. A route
 * under /accounts/:accountId that does not declare its access fails at start-up,
 * so no account route can skip the check.
 */
export function registerAccess(app: FastifyInstance, deps: AppDeps): void {
  app.decorateRequest('identity', null);
  app.decorateRequest('role', null);

  app.addHook('onRoute', (route: RouteOptions) => {
    const access = route.config?.access;
    if (isAccountRoute(route.url) && !access) {
      throw new Error(`Route ${String(route.method)} ${route.url} must declare config.access`);
    }
    if (!access) return;
    const check = async (request: FastifyRequest) => {
      const identity = requireIdentity(request);
      const { accountId } = request.params as { accountId: string };
      // An id that cannot be an account id names no account; the database would reject it.
      if (!UUID_PATTERN.test(accountId)) throw accountNotFound();
      const role = await findRole(deps.db, accountId, identity.personId);
      if (!role) throw accountNotFound();
      if (access !== 'member' && !roleMay(role, access)) throw roleForbidden();
      request.role = role;
    };
    // preValidation, so a refused role is answered before any body is validated.
    const existing = route.preValidation ? [route.preValidation].flat() : [];
    route.preValidation = [check, ...existing];
  });

  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.config?.public) return;
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
    const identity = token ? await deps.authenticator.authenticate(token) : null;
    if (!identity) throw unauthenticated();
    await upsertPerson(deps.db, identity.personId, identity.email);
    request.identity = identity;
  });
}
