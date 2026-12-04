/** An error the API answers with its own status and code. */
export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Sign in to continue.');

/** One code for every action a member's role does not allow, on every client. */
export const roleForbidden = () =>
  new ApiError(403, 'role_forbidden', 'Your role on this account does not allow this action.');

/** A missing account and an account the caller cannot see read the same. */
export const accountNotFound = () => new ApiError(404, 'account_not_found', 'Account not found.');
