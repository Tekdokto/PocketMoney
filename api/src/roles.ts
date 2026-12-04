export const ROLES = ['owner', 'sharing_adult', 'viewer', 'child'] as const;
export type Role = (typeof ROLES)[number];

/** The roles an owner may give an adult by invitation or by a role change. */
export const INVITABLE_ROLES = ['sharing_adult', 'viewer'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isInvitableRole(value: unknown): value is InvitableRole {
  return typeof value === 'string' && (INVITABLE_ROLES as readonly string[]).includes(value);
}

/** Every action on an account that depends on the caller's role. */
export const ACTIONS = {
  inviteMember: ['owner'],
  removeMember: ['owner'],
  changeMember: ['owner'],
  deleteAccount: ['owner'],
} as const satisfies Record<string, readonly Role[]>;

export type Action = keyof typeof ACTIONS;

export function roleMay(role: Role, action: Action): boolean {
  return (ACTIONS[action] as readonly Role[]).includes(role);
}
