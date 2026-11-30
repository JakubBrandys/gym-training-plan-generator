import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  decodeProtectedHeader,
  errors,
  jwtVerify,
  type JWTVerifyGetKey,
} from 'jose';
import type { AuthUser } from './auth-user.js';
import { getSupabaseUrl, SUPABASE_JWKS } from './jwks.provider.js';

const LOGGED_TOKEN_ERRORS = [
  errors.JWTClaimValidationFailed,
  errors.JWKSNoMatchingKey,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
];

const SILENT_TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTInvalid,
  errors.JWSInvalid,
];

const MAX_LOGGED_VALUE_LENGTH = 100;
const MISSING_LOGGED_VALUE = 'none';

type LoggedValue = string | string[] | undefined;

const sanitizeForLog = (value: LoggedValue): string => {
  if (value === undefined || value === '') {
    return MISSING_LOGGED_VALUE;
  }
  const text = Array.isArray(value) ? value.join(',') : value;
  return text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .slice(0, MAX_LOGGED_VALUE_LENGTH);
};

const formatFields = (fields: Record<string, LoggedValue>): string => {
  return Object.entries(fields)
    .map(([key, value]) => `${key}=${sanitizeForLog(value)}`)
    .join(' ');
};

@Injectable()
export class SupabaseJwtVerifier {
  private readonly logger = new Logger(SupabaseJwtVerifier.name);
  private readonly issuer: string;

  constructor(@Inject(SUPABASE_JWKS) private readonly jwks: JWTVerifyGetKey) {
    this.issuer = `${getSupabaseUrl()}/auth/v1`;
  }

  async verify(token: string): Promise<AuthUser> {
    let payload: Awaited<ReturnType<typeof jwtVerify>>['payload'];
    try {
      ({ payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        audience: 'authenticated',
        algorithms: ['ES256', 'RS256'],
      }));
    } catch (e) {
      if (LOGGED_TOKEN_ERRORS.some((ErrorType) => e instanceof ErrorType)) {
        this.logger.warn(this.describeRejection(e as Error, token));
        throw new UnauthorizedException('Invalid token');
      }
      if (SILENT_TOKEN_ERRORS.some((ErrorType) => e instanceof ErrorType)) {
        throw new UnauthorizedException('Invalid token');
      }
      this.logger.warn(
        `Token verification unavailable: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`,
      );
      throw new ServiceUnavailableException(
        'Authentication provider unavailable',
      );
    }

    const { sub, email, role, is_anonymous: isAnonymous } = payload;
    if (
      role !== 'authenticated' ||
      typeof sub !== 'string' ||
      sub.length === 0 ||
      typeof email !== 'string' ||
      email.length === 0 ||
      isAnonymous === true
    ) {
      throw new UnauthorizedException('Invalid token');
    }

    return { id: sub, email };
  }

  private describeRejection(error: Error, token: string): string {
    const prefix = `Token rejected: ${error.name}`;
    if (error instanceof errors.JWTClaimValidationFailed) {
      return `${prefix} ${formatFields({
        expectedIssuer: this.issuer,
        claim: error.claim,
        reason: error.reason,
        tokenIssuer: error.payload.iss,
        tokenAudience: error.payload.aud,
      })}`;
    }
    try {
      const { kid, alg } = decodeProtectedHeader(token);
      return `${prefix} ${formatFields({ expectedIssuer: this.issuer, kid, alg })}`;
    } catch (headerError) {
      this.logger.warn(
        `Token header unreadable after ${error.name}: ${headerError instanceof Error ? `${headerError.name}: ${headerError.message}` : String(headerError)}`,
      );
      return `${prefix} ${formatFields({ expectedIssuer: this.issuer })}`;
    }
  }
}
