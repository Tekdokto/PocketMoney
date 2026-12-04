import { CognitoJwtVerifier } from 'aws-jwt-verify';

/** The signed-in adult behind a request. */
export interface Identity {
  /** The Cognito `sub`. */
  personId: string;
  email: string;
  /** True when the identity provider verified the email address. */
  emailVerified: boolean;
}

/** Turns a bearer token into an identity, or null when the token is not valid. */
export interface Authenticator {
  authenticate(token: string): Promise<Identity | null>;
}

/**
 * Verifies Cognito ID tokens from the adult user pool. The ID token carries the
 * email address, which invitations compare against.
 */
export function cognitoAuthenticator(userPoolId: string, clientId: string): Authenticator {
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'id' });
  return {
    async authenticate(token) {
      try {
        const payload = await verifier.verify(token);
        const email = payload.email;
        if (typeof email !== 'string') return null;
        return { personId: payload.sub, email, emailVerified: payload.email_verified === true };
      } catch {
        return null;
      }
    },
  };
}
