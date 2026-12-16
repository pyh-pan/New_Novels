import crypto from "node:crypto";
import type { Pool } from "pg";
import type { AuthMode } from "@new-novels/contracts";
import { AppError, type AuthenticatedPrincipal, type AuthPort } from "@new-novels/ports";

export interface JwtAccessClaims {
  sub: string;
  role: "player" | "creator" | "admin";
  sid?: string;
  iat: number;
  exp: number;
}

export interface IssuedRefreshSession {
  sessionId: string;
  familyId: string;
  refreshToken: string;
  expiresAt: string;
}

export interface WebCryptoJwtAuthOptions {
  pool: Pool;
  secret: string;
  authMode?: Exclude<AuthMode, "cowork_sso">;
  cookieName?: string;
  accessTokenTtlSeconds?: number;
  refreshTokenTtlDays?: number;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const normalized = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  return Buffer.from(normalized, "base64");
}

function parseCookies(cookieHeader: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      map.set(key, decodeURIComponent(val));
    }
  }
  return map;
}

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Stage 2/3 Cloud JWT + Refresh Session adapter using Node built-in `node:crypto` HMAC-SHA256.
 * Zero external JWT packages; supports both Web HttpOnly Cookie and iOS/Android Bearer tokens,
 * plus rotating refresh session families with automatic replay-attack revocation.
 */
export class WebCryptoJwtAuthAdapter implements AuthPort {
  readonly authMode: Exclude<AuthMode, "cowork_sso">;
  readonly supportedProviders = ["email_password", "google", "apple", "wechat"];

  private readonly pool: Pool;
  private readonly secret: string;
  private readonly cookieName: string;
  private readonly accessTokenTtlSeconds: number;
  private readonly refreshTokenTtlDays: number;

  constructor(options: WebCryptoJwtAuthOptions) {
    if (!options.secret || options.secret.length < 16) {
      throw new Error("WebCryptoJwtAuthAdapter requires a secret of at least 16 characters");
    }
    this.pool = options.pool;
    this.secret = options.secret;
    this.authMode = options.authMode ?? "bearer_jwt";
    this.cookieName = options.cookieName ?? "nn_access_token";
    this.accessTokenTtlSeconds = options.accessTokenTtlSeconds ?? 900;
    this.refreshTokenTtlDays = options.refreshTokenTtlDays ?? 30;
  }

  issueAccessToken(input: {
    userId: string;
    role: "player" | "creator" | "admin";
    sessionId?: string;
    ttlSeconds?: number;
  }): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const claims: JwtAccessClaims = {
      sub: input.userId,
      role: input.role,
      ...(input.sessionId ? { sid: input.sessionId } : {}),
      iat: nowSec,
      exp: nowSec + (input.ttlSeconds ?? this.accessTokenTtlSeconds)
    };
    const payload = base64UrlEncode(JSON.stringify(claims));
    const signingInput = `${header}.${payload}`;
    const sig = crypto.createHmac("sha256", this.secret).update(signingInput, "utf8").digest();
    return `${signingInput}.${base64UrlEncode(sig)}`;
  }

  verifyAccessToken(token: string): JwtAccessClaims {
    const parts = token.split(".");
    if (parts.length !== 3) {
      throw new AppError("UNAUTHENTICATED", 401, "Malformed JWT access token");
    }
    const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac("sha256", this.secret)
      .update(signingInput, "utf8")
      .digest();
    const providedSig = base64UrlDecode(sigB64);

    if (
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig)
    ) {
      throw new AppError("UNAUTHENTICATED", 401, "Invalid JWT signature");
    }

    let claims: Partial<JwtAccessClaims>;
    try {
      const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as { alg?: string };
      if (header.alg !== "HS256") {
        throw new Error("Unsupported alg");
      }
      claims = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as Partial<JwtAccessClaims>;
    } catch {
      throw new AppError("UNAUTHENTICATED", 401, "Invalid JWT payload");
    }

    if (!claims.sub || typeof claims.exp !== "number" || typeof claims.iat !== "number") {
      throw new AppError("UNAUTHENTICATED", 401, "Incomplete JWT claims");
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (claims.exp <= nowSec) {
      throw new AppError("TOKEN_EXPIRED", 401, "Access token expired");
    }

    return {
      sub: claims.sub,
      role: claims.role ?? "player",
      sid: claims.sid,
      iat: claims.iat,
      exp: claims.exp
    };
  }

  async issueRefreshSession(params: {
    userId: string;
    clientPlatform: "web" | "ios" | "android";
    deviceId?: string | null;
    userAgent?: string | null;
    familyId?: string;
  }): Promise<IssuedRefreshSession> {
    const rawToken = base64UrlEncode(crypto.randomBytes(32));
    const tokenHash = hashOpaqueToken(rawToken);
    const familyId = params.familyId ?? crypto.randomUUID();
    const expiresAt = new Date(Date.now() + this.refreshTokenTtlDays * 24 * 60 * 60 * 1000);

    const res = await this.pool.query<{ id: string; family_id: string; expires_at: Date }>(
      `
        INSERT INTO refresh_sessions (
          user_id,
          family_id,
          token_hash,
          client_platform,
          device_id,
          user_agent,
          expires_at
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)
        RETURNING id, family_id, expires_at
      `,
      [
        params.userId,
        familyId,
        tokenHash,
        params.clientPlatform,
        params.deviceId ?? null,
        params.userAgent ?? null,
        expiresAt
      ]
    );
    const row = res.rows[0]!;
    return {
      sessionId: row.id,
      familyId: row.family_id,
      refreshToken: rawToken,
      expiresAt: row.expires_at.toISOString()
    };
  }

  /**
   * Rotates a refresh token atomically.
   * If a previously rotated or revoked token is presented again, revokes the ENTIRE session family
   * and throws 401 REFRESH_TOKEN_REUSED.
   */
  async rotateRefreshSession(params: {
    rawRefreshToken: string;
    userAgent?: string | null;
  }): Promise<{
    userId: string;
    role: "player" | "creator" | "admin";
    accessToken: string;
    refresh: IssuedRefreshSession;
  }> {
    const tokenHash = hashOpaqueToken(params.rawRefreshToken);
    const client = await this.pool.connect();

    try {
      await client.query("BEGIN");

      const sessRes = await client.query<{
        id: string;
        user_id: string;
        family_id: string;
        client_platform: "web" | "ios" | "android";
        device_id: string | null;
        expires_at: Date;
        rotated_at: Date | null;
        revoked_at: Date | null;
      }>(`SELECT * FROM refresh_sessions WHERE token_hash = $1 FOR UPDATE`, [tokenHash]);
      const sess = sessRes.rows[0];
      if (!sess) {
        await client.query("COMMIT");
        throw new AppError("UNAUTHENTICATED", 401, "Invalid refresh token");
      }

      if (sess.rotated_at !== null || sess.revoked_at !== null) {
        await client.query(
          `UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id = $1::uuid`,
          [sess.family_id]
        );
        await client.query("COMMIT");
        throw new AppError(
          "REFRESH_TOKEN_REUSED",
          401,
          "Refresh token reuse detected; session family revoked"
        );
      }

      if (sess.expires_at.getTime() <= Date.now()) {
        await client.query(`UPDATE refresh_sessions SET revoked_at = now() WHERE id = $1::uuid`, [
          sess.id
        ]);
        await client.query("COMMIT");
        throw new AppError("TOKEN_EXPIRED", 401, "Refresh token expired");
      }

      const userRes = await client.query<{
        id: string;
        status: string;
        role: "player" | "creator" | "admin";
      }>(`SELECT id, status, role FROM users WHERE id = $1::uuid`, [sess.user_id]);
      const user = userRes.rows[0];
      if (!user || user.status !== "active") {
        await client.query("COMMIT");
        throw new AppError("FORBIDDEN", 403, "User account is not active");
      }

      await client.query(`UPDATE refresh_sessions SET rotated_at = now() WHERE id = $1::uuid`, [
        sess.id
      ]);

      const nextRaw = base64UrlEncode(crypto.randomBytes(32));
      const nextHash = hashOpaqueToken(nextRaw);
      const nextExpiresAt = new Date(Date.now() + this.refreshTokenTtlDays * 24 * 60 * 60 * 1000);

      const nextRes = await client.query<{ id: string; family_id: string; expires_at: Date }>(
        `
          INSERT INTO refresh_sessions (
            user_id,
            family_id,
            token_hash,
            client_platform,
            device_id,
            user_agent,
            expires_at
          )
          VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)
          RETURNING id, family_id, expires_at
        `,
        [
          sess.user_id,
          sess.family_id,
          nextHash,
          sess.client_platform,
          sess.device_id,
          params.userAgent ?? null,
          nextExpiresAt
        ]
      );
      await client.query("COMMIT");

      const nextRow = nextRes.rows[0]!;
      const accessToken = this.issueAccessToken({
        userId: user.id,
        role: user.role,
        sessionId: nextRow.id
      });

      return {
        userId: user.id,
        role: user.role,
        accessToken,
        refresh: {
          sessionId: nextRow.id,
          familyId: nextRow.family_id,
          refreshToken: nextRaw,
          expiresAt: nextRow.expires_at.toISOString()
        }
      };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback failure.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async authenticate(headers: Headers): Promise<AuthenticatedPrincipal> {
    let token: string | null = null;
    const authHeader = headers.get("authorization");
    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      token = authHeader.slice(7).trim();
    }
    if (!token) {
      const cookies = parseCookies(headers.get("cookie"));
      token = cookies.get(this.cookieName) ?? null;
    }
    if (!token) {
      throw new AppError("UNAUTHENTICATED", 401, "Missing authentication token");
    }

    const claims = this.verifyAccessToken(token);

    if (claims.sid) {
      const sessRes = await this.pool.query<{ revoked_at: Date | null; expires_at: Date }>(
        `SELECT revoked_at, expires_at FROM refresh_sessions WHERE id = $1::uuid AND user_id = $2::uuid`,
        [claims.sid, claims.sub]
      );
      const sess = sessRes.rows[0];
      if (!sess || sess.revoked_at !== null || sess.expires_at.getTime() <= Date.now()) {
        throw new AppError("UNAUTHENTICATED", 401, "Session has been revoked or expired");
      }
    }

    const userRes = await this.pool.query<{
      id: string;
      status: string;
      display_name: string;
      handle: string | null;
      email: string | null;
      avatar_url: string | null;
      role: "player" | "creator" | "admin";
    }>(
      `SELECT id, status, display_name, handle, email, avatar_url, role FROM users WHERE id = $1::uuid`,
      [claims.sub]
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError("UNAUTHENTICATED", 401, "User not found");
    }
    if (user.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "User account is suspended or deleted");
    }

    return {
      userId: user.id,
      displayName: user.display_name,
      handle: user.handle,
      email: user.email,
      avatarUrl: user.avatar_url,
      role: user.role,
      authMode: this.authMode
    };
  }
}
