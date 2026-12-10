import type { ApiEvent } from './http.js';

export class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

/**
 * Auth port: request → verified appId, or UnauthorizedError. Swappable —
 * the default reads the API Gateway JWT authorizer claims (Cognito); swap in
 * any other implementation at the composition root without touching handlers.
 */
export interface IdentityVerifier {
  verify(event: ApiEvent): string;
}

/** Default: the `sub` claim placed by the API Gateway JWT authorizer. */
export class ApiGatewayJwtVerifier implements IdentityVerifier {
  verify(event: ApiEvent): string {
    const sub = event.requestContext.authorizer?.jwt?.claims?.sub;
    if (typeof sub !== 'string' || sub.length === 0) throw new UnauthorizedError();
    return sub;
  }
}

/** Permissive stub for when the auth feature is switched off (local dev). */
export class PermissiveIdentityVerifier implements IdentityVerifier {
  verify(_event: ApiEvent): string {
    return 'anonymous';
  }
}
