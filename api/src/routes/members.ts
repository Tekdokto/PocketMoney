import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../app.js';
import { ApiError } from '../errors.js';
import { listMembers, setMemberRole } from '../memberships.js';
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
  };
