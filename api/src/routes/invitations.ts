import type { FastifyPluginAsync } from 'fastify';
import { requireIdentity } from '../access.js';
import type { AppDeps } from '../app.js';
import { ApiError } from '../errors.js';
import {
  alreadyMember,
  assertOpen,
  emailBelongsToMember,
  expiresAt,
  findInvitationByToken,
  hashToken,
  insertInvitation,
  invitationUsed,
  markAccepted,
  newInvitationToken,
  normaliseEmail,
} from '../invitations.js';
import { addMember, findRole, getAccount } from '../memberships.js';
import { INVITABLE_ROLES, isInvitableRole } from '../roles.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const invitationRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    /** The owner invites an adult by email as a sharing adult or a viewer. */
    app.post<{ Params: { accountId: string }; Body: { email: string; role: string } }>(
      '/accounts/:accountId/invitations',
      {
        config: { access: 'inviteMember' },
        schema: {
          body: {
            type: 'object',
            required: ['email', 'role'],
            properties: { email: { type: 'string' }, role: { type: 'string' } },
          },
        },
      },
      async (request, reply) => {
        const identity = requireIdentity(request);
        const { accountId } = request.params;
        const { role } = request.body;
        const email = normaliseEmail(request.body.email);
        if (!isInvitableRole(role)) {
          throw new ApiError(
            400,
            'invalid_invitation_role',
            `An invitation can only be for the ${INVITABLE_ROLES.join(' or ')} role.`,
          );
        }
        if (!EMAIL_PATTERN.test(email)) {
          throw new ApiError(400, 'invalid_email', 'Enter a valid email address.');
        }
        if (await emailBelongsToMember(deps.db, accountId, email)) throw alreadyMember();

        const account = await getAccount(deps.db, accountId);
        const token = newInvitationToken();
        const sentAt = deps.now();
        // The invitation is stored only if its email goes out.
        const invitation = await deps.db.transaction(async (tx) => {
          const row = await insertInvitation(tx, {
            accountId,
            email,
            role,
            tokenHash: hashToken(token),
            senderId: identity.personId,
            sentAt,
          });
          const link = `${deps.appBaseUrl}/invitations/${encodeURIComponent(token)}`;
          const roleName = role === 'sharing_adult' ? 'a sharing adult' : 'a viewer';
          await deps.email.send({
            to: email,
            subject: `You're invited to ${account!.name} on PocketPurse`,
            text: [
              `${identity.email} invited you to join the account "${account!.name}" on PocketPurse as ${roleName}.`,
              '',
              `Open this link to accept: ${link}`,
              '',
              'The invitation expires in 14 days.',
            ].join('\n'),
          });
          return row;
        });

        return reply.status(201).send({
          invitation: { id: invitation.id, email, role, sentAt, expiresAt: expiresAt(sentAt) },
        });
      },
    );

    /** What an invitation link offers. Open to anyone holding the link, signed in or not. */
    app.get<{ Params: { token: string } }>(
      '/invitations/:token',
      { config: { public: true } },
      async (request) => {
        const invitation = assertOpen(await findInvitationByToken(deps.db, request.params.token), deps.now());
        return {
          invitation: {
            accountName: invitation.accountName,
            role: invitation.role,
            email: invitation.email,
            invitedBy: invitation.senderEmail,
            expiresAt: expiresAt(invitation.sentAt),
          },
        };
      },
    );

    /** A signed-in invitee joins the account with the invited role. */
    app.post<{ Params: { token: string } }>('/invitations/:token/accept', async (request) => {
      const identity = requireIdentity(request);
      const now = deps.now();
      const invitation = assertOpen(await findInvitationByToken(deps.db, request.params.token), now);
      if (await findRole(deps.db, invitation.accountId, identity.personId)) throw alreadyMember();

      await deps.db.transaction(async (tx) => {
        if (!(await markAccepted(tx, invitation.id, identity.personId, now))) throw invitationUsed();
        await addMember(tx, invitation.accountId, identity.personId, invitation.role);
      });
      return { account: { id: invitation.accountId, name: invitation.accountName, role: invitation.role } };
    });
  };
