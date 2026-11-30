import {
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import type { Profile } from '../generated/prisma/client.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import { AuthGuard } from './auth.guard.js';
import type { AuthenticatedRequest } from './auth-user.js';
import { SUPABASE_JWKS } from './jwks.provider.js';
import { Public } from './public.decorator.js';
import { SupabaseJwtVerifier } from './supabase-jwt.verifier.js';

const SUPABASE_URL = 'https://test-project.supabase.co';
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const USER_ID = '6f1c1f0e-7a8b-4c1d-9e2f-0a1b2c3d4e5f';
const EMAIL = 'member@example.com';

@Public()
class PublicController {
  handler(): void {}
}

class GatedController {
  handler(): void {}
}

const makeProfile = (overrides: Partial<Profile> = {}): Profile => {
  return {
    id: USER_ID,
    email: EMAIL,
    role: 'MEMBER',
    blockedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
};

const makeContext = (
  request: Partial<AuthenticatedRequest>,
  controller: new () => { handler(): void } = GatedController,
): ExecutionContext => {
  return {
    getHandler: () => controller.prototype.handler,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
};

const requestWith = (authorization?: string): Partial<AuthenticatedRequest> => {
  return {
    headers: authorization === undefined ? {} : { authorization },
  } as Partial<AuthenticatedRequest>;
};

describe('AuthGuard', () => {
  let signingKey: CryptoKey;
  let localJwks: JWTVerifyGetKey;
  let otherKey: CryptoKey;
  const resolve = vi.fn();
  let previousSupabaseUrl: string | undefined;

  beforeAll(async () => {
    previousSupabaseUrl = process.env.SUPABASE_URL;
    process.env.SUPABASE_URL = `${SUPABASE_URL}/`;

    const pair = await generateKeyPair('ES256');
    signingKey = pair.privateKey;
    const jwk = await exportJWK(pair.publicKey);
    const jwks: JSONWebKeySet = {
      keys: [{ ...jwk, kid: 'test-key', alg: 'ES256' }],
    };
    localJwks = createLocalJWKSet(jwks);

    otherKey = (await generateKeyPair('ES256')).privateKey;
  });

  afterAll(() => {
    if (previousSupabaseUrl === undefined) {
      delete process.env.SUPABASE_URL;
    } else {
      process.env.SUPABASE_URL = previousSupabaseUrl;
    }
  });

  let warn: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    warn.mockRestore();
  });

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    resolve.mockReset();
    resolve.mockResolvedValue(makeProfile());
  });

  const createGuard = async (
    jwks: JWTVerifyGetKey = localJwks,
  ): Promise<AuthGuard> => {
    const module = await Test.createTestingModule({
      providers: [
        AuthGuard,
        Reflector,
        SupabaseJwtVerifier,
        { provide: SUPABASE_JWKS, useValue: jwks },
        { provide: ProfilesService, useValue: { resolve } },
      ],
    }).compile();
    return module.get(AuthGuard);
  };

  interface TokenOptions {
    claims?: Record<string, unknown>;
    issuer?: string;
    audience?: string;
    expiresAt?: number | string;
    key?: CryptoKey;
    kid?: string;
  }

  const signToken = (options: TokenOptions = {}): Promise<string> => {
    return new SignJWT({
      email: EMAIL,
      role: 'authenticated',
      is_anonymous: false,
      ...options.claims,
    })
      .setProtectedHeader({ alg: 'ES256', kid: options.kid ?? 'test-key' })
      .setSubject(USER_ID)
      .setIssuer(options.issuer ?? ISSUER)
      .setAudience(options.audience ?? 'authenticated')
      .setIssuedAt()
      .setExpirationTime(options.expiresAt ?? '1h')
      .sign(options.key ?? signingKey);
  };

  const bearer = async (options?: TokenOptions): Promise<string> => {
    return `Bearer ${await signToken(options)}`;
  };

  const signRawToken = (claims: Record<string, unknown>): Promise<string> => {
    return new SignJWT({
      email: EMAIL,
      role: 'authenticated',
      is_anonymous: false,
      sub: USER_ID,
      iss: ISSUER,
      aud: 'authenticated',
      ...claims,
    } as JWTPayload)
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(signingKey);
  };

  const encodeSegment = (value: unknown): string => {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
  };

  const forgeToken = (header: Record<string, unknown>): string => {
    return `${encodeSegment(header)}.${encodeSegment({ iss: ISSUER })}.c2ln`;
  };

  const loggedWarnings = (): string => {
    return warn.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');
  };

  const expectSingleRejectionWarning = (
    token: string,
    ...fragments: string[]
  ): void => {
    expect(warn).toHaveBeenCalledTimes(1);
    const output = loggedWarnings();
    for (const fragment of fragments) {
      expect(output).toContain(fragment);
    }
    expect(output).not.toContain(token);
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(USER_ID);
  };

  const expectRejection = async (token: string): Promise<void> => {
    const guard = await createGuard();

    await expect(
      guard.canActivate(makeContext(requestWith(`Bearer ${token}`))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  };

  it('allows a public route without an Authorization header', async () => {
    const guard = await createGuard();

    await expect(
      guard.canActivate(makeContext(requestWith(), PublicController)),
    ).resolves.toBe(true);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects a missing Authorization header with 401', async () => {
    const guard = await createGuard();

    await expect(
      guard.canActivate(makeContext(requestWith())),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a non-Bearer scheme with 401', async () => {
    const guard = await createGuard();
    const token = await signToken();

    await expect(
      guard.canActivate(makeContext(requestWith(`Basic ${token}`))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('allows a valid token and attaches request.user', async () => {
    const guard = await createGuard();
    const request = requestWith(await bearer());

    await expect(guard.canActivate(makeContext(request))).resolves.toBe(true);
    expect(resolve).toHaveBeenCalledWith({ id: USER_ID, email: EMAIL });
    expect(request.user).toEqual({ id: USER_ID, email: EMAIL, role: 'MEMBER' });
  });

  it('rejects an expired token with 401', async () => {
    const guard = await createGuard();
    const expiredAt = Math.floor(Date.now() / 1000) - 60;

    await expect(
      guard.canActivate(
        makeContext(requestWith(await bearer({ expiresAt: expiredAt }))),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not log an expired token', async () => {
    const expiredAt = Math.floor(Date.now() / 1000) - 60;

    await expectRejection(await signToken({ expiresAt: expiredAt }));

    expect(warn).not.toHaveBeenCalled();
  });

  it('rejects a token with the wrong issuer with 401 and logs the issuers', async () => {
    const wrongIssuer = 'https://evil.supabase.co/auth/v1';
    const token = await signToken({ issuer: wrongIssuer });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JWTClaimValidationFailed',
      'claim=iss',
      `expectedIssuer=${ISSUER}`,
      `tokenIssuer=${wrongIssuer}`,
    );
  });

  it('rejects a token with the wrong audience with 401 and logs the audience', async () => {
    const token = await signToken({ audience: 'anon' });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JWTClaimValidationFailed',
      'claim=aud',
      'tokenAudience=anon',
    );
  });

  it('rejects a token signed by a different key with 401 and logs the kid', async () => {
    const token = await signToken({ key: otherKey });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JWSSignatureVerificationFailed',
      'kid=test-key',
    );
  });

  it('rejects a token with an unknown kid with 401 and logs the kid', async () => {
    const token = await signToken({ kid: 'rotated-away-key' });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JWKSNoMatchingKey',
      'kid=rotated-away-key',
    );
  });

  it('logs a kid containing a newline on a single line', async () => {
    const token = await signToken({ kid: 'forged\nWARN injected line' });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JWKSNoMatchingKey',
      'kid=forged WARN injected line',
    );
    expect(loggedWarnings()).not.toContain('\n');
  });

  it('replaces bidirectional format characters in a kid', async () => {
    const token = await signToken({ kid: 'evil‮txt' });

    await expectRejection(token);

    expectSingleRejectionWarning(token, 'JWKSNoMatchingKey', 'kid=evil txt');
    expect(loggedWarnings()).not.toContain('‮');
  });

  it('caps a long kid at 100 characters', async () => {
    const token = await signToken({ kid: 'k'.repeat(300) });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JWKSNoMatchingKey',
      `kid=${'k'.repeat(100)} alg=ES256`,
    );
  });

  it('logs a non-string kid as a single rejection line', async () => {
    const token = forgeToken({ alg: 'ES256', kid: 123 });

    await expectRejection(token);

    expectSingleRejectionWarning(token, 'JWKSNoMatchingKey', 'kid=123');
    expect(loggedWarnings()).not.toContain('unreadable');
  });

  it('rejects a token with a disallowed algorithm with 401 and logs the alg', async () => {
    const token = forgeToken({ alg: 'HS256', kid: 'test-key' });

    await expectRejection(token);

    expectSingleRejectionWarning(
      token,
      'JOSEAlgNotAllowed',
      'kid=test-key alg=HS256',
    );
  });

  it('rejects a token with an unsupported critical header with 401 and logs it', async () => {
    const token = forgeToken({
      alg: 'ES256',
      kid: 'test-key',
      crit: ['x'],
      x: 1,
    });

    await expectRejection(token);

    expectSingleRejectionWarning(token, 'JOSENotSupported', 'kid=test-key');
  });

  it.each([
    {
      label: 'a numeric issuer',
      claims: { iss: 123 },
      fragment: 'tokenIssuer=123',
    },
    {
      label: 'a null issuer',
      claims: { iss: null },
      fragment: 'tokenIssuer=none',
    },
    {
      label: 'an object audience',
      claims: { aud: { a: 1 } },
      fragment: 'tokenAudience={"a":1}',
    },
  ])(
    'rejects a token with $label with 401 and logs it',
    async ({ claims, fragment }) => {
      const token = await signRawToken(claims);

      await expectRejection(token);

      expectSingleRejectionWarning(token, 'JWTClaimValidationFailed', fragment);
    },
  );

  it('rejects a token whose role is not authenticated with 401', async () => {
    const guard = await createGuard();

    await expect(
      guard.canActivate(
        makeContext(requestWith(await bearer({ claims: { role: 'anon' } }))),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects an anonymous-user token with 401', async () => {
    const guard = await createGuard();

    await expect(
      guard.canActivate(
        makeContext(
          requestWith(await bearer({ claims: { is_anonymous: true } })),
        ),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('returns 503 when the JWKS rejects with a fetch error', async () => {
    const failingJwks: JWTVerifyGetKey = () =>
      Promise.reject(new TypeError('fetch failed'));
    const guard = await createGuard(failingJwks);

    await expect(
      guard.canActivate(makeContext(requestWith(await bearer()))),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(resolve).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('TypeError: fetch failed'),
    );
  });

  it('returns 503 when the JWKS fetch times out', async () => {
    const timingOutJwks: JWTVerifyGetKey = () =>
      Promise.reject(new errors.JWKSTimeout());
    const guard = await createGuard(timingOutJwks);

    await expect(
      guard.canActivate(makeContext(requestWith(await bearer()))),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('JWKSTimeout'));
  });

  it('does not log ordinary invalid tokens', async () => {
    const guard = await createGuard();

    await expect(
      guard.canActivate(makeContext(requestWith('Bearer not-a-jwt'))),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(warn).not.toHaveBeenCalled();
  });

  it('rejects a blocked profile with 403', async () => {
    resolve.mockResolvedValue(makeProfile({ blockedAt: new Date() }));
    const guard = await createGuard();
    const request = requestWith(await bearer());

    await expect(
      guard.canActivate(makeContext(request)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(request.user).toBeUndefined();
  });
});
