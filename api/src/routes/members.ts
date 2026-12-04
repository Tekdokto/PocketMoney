import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../app.js';
import { ApiError, roleForbidden } from '../errors.js';
import { requireIdentity } from '../access.js';
import { cancelPendingInvitations } from '../invitations.js';
import { deleteMembership, listMembers, setMemberRole } from '../memberships.js';
import { INVITABLE_ROLES, isInvitableRole } from '../roles.js';

interface MemberParams {
  accountId: string;
  personId: string;
}

const memberNotFound = () => new ApiError(404, 'member_not_found', 'That person is not a member of this account.');

export const memberRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { accountId: string } }>(
      '/accounts/:accountId/members',
      { config: { access: 'member' } },
      async (request) => ({ members: await listMembers(deps.db, request.params.accountId) }),
    );

    /** The owner moves an adult member between sharing adult and viewer. */
    app.patch<{ Params: MemberParams; Body: { role: string } }>(
      '/accounts/:accountId/members/:personId',
      {
        config: { access: 'changeMember' },
        schema: {
          body: {
            type: 'object',
            required: ['role'],
            properties: { role: { type: 'string' } },
          },
        },
      },
      async (request) => {
        const { accountId, personId } = request.params;
        const { role } = request.body;
        if (!isInvitableRole(role)) {
          throw new ApiError(400, 'invalid_role', `A member's role can only change to ${INVITABLE_ROLES.join(' or ')}.`);
        }
        const target = (await listMembers(deps.db, accountId)).find((m) => m.personId === personId);
        if (!target) throw memberNotFound();
        if (target.role === 'owner' || target.role === 'child') {
          throw new ApiError(400, 'role_fixed', `The ${target.role}'s role cannot change.`);
        }
        await setMemberRole(deps.db, accountId, personId, role);
        return { member: { ...target, role } };
      },
    );

    /** The owner ends a sharing adult's or a viewer's access to the account. */
    app.delete<{ Params: MemberParams }>(
      '/accounts/:accountId/members/:personId',
      { config: { access: 'removeMember' } },
      async (request, reply) => {
        const { accountId, personId } = request.params;
        if (personId === requireIdentity(request).personId) {
          throw new ApiError(400, 'owner_cannot_be_removed', 'The owner cannot be removed from the account.');
        }
        const target = (await listMembers(deps.db, accountId)).find((m) => m.personId === personId);
        if (!target) throw memberNotFound();
        if (target.role !== 'sharing_adult' && target.role !== 'viewer') {
          throw new ApiError(400, 'member_not_removable', `The ${target.role} cannot be removed here.`);
        }
        await deleteMembership(deps.db, accountId, personId);
        await cancelPendingInvitations(deps.db, accountId, target.email);
        return reply.status(204).send();
      },
    );

    /** A sharing adult or a viewer ends their own access to the account. */
    app.post<{ Params: { accountId: string } }>(
      '/accounts/:accountId/leave',
      { config: { access: 'member' } },
      async (request, reply) => {
        const { accountId } = request.params;
        if (request.role === 'owner') {
          throw new ApiError(400, 'owner_cannot_leave', 'The owner cannot leave the account.');
        }
        if (request.role !== 'sharing_adult' && request.role !== 'viewer') throw roleForbidden();
        const identity = requireIdentity(request);
        await deleteMembership(deps.db, accountId, identity.personId);
        await cancelPendingInvitations(deps.db, accountId, identity.email);
        return reply.status(204).send();
      },
    );
  };
