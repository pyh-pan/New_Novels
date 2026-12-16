import type { Pool } from "pg";
import { AppError, type AuthenticatedPrincipal, type AuthPort } from "@new-novels/ports";

export interface ParsedCoworkSsoUser {
  providerSubject: string;
  displayName: string;
  handle: string | null;
  email: string | null;
  avatarUrl: string | null;
  rawProfile: Record<string, unknown>;
}

/**
 * Parses CoWork Guard's `Decrypted-Userinfo` header strictly per CoWork SSO contract:
 * - Missing or invalid header ALWAYS throws 401 UNAUTHENTICATED (zero anonymous fallback).
 * - Always re-encodes latin1 -> utf-8 before JSON.parse so CJK display names never mojibake.
 * - Never reads fields outside the Guard header contract.
 */
export function parseCoworkUserinfoHeader(raw: string | null): ParsedCoworkSsoUser {
  if (!raw || raw.trim().length === 0) {
    throw new AppError("UNAUTHENTICATED", 401, "Missing Decrypted-Userinfo SSO header");
  }

  let parsed: unknown;
  try {
    const utf8Text = Buffer.from(raw, "latin1").toString("utf-8");
    parsed = JSON.parse(utf8Text);
  } catch {
    throw new AppError("UNAUTHENTICATED", 401, "Malformed Decrypted-Userinfo SSO header");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("UNAUTHENTICATED", 401, "Invalid Decrypted-Userinfo payload");
  }

  const obj = parsed as Record<string, unknown>;
  const rawUserId = obj.userId ?? obj.id ?? obj.uid;
  const providerSubject =
    typeof rawUserId === "string" || typeof rawUserId === "number"
      ? String(rawUserId).trim()
      : "";

  if (!providerSubject) {
    throw new AppError("UNAUTHENTICATED", 401, "Decrypted-Userinfo missing userId");
  }

  const email = typeof obj.email === "string" && obj.email.trim() ? obj.email.trim() : null;
  const emailAlias =
    typeof obj.emailAlias === "string" && obj.emailAlias.trim() ? obj.emailAlias.trim() : null;
  const rawDisplayName =
    typeof obj.displayName === "string" && obj.displayName.trim() ? obj.displayName.trim() : null;
  const username =
    typeof obj.username === "string" && obj.username.trim() ? obj.username.trim() : null;
  const nickname =
    typeof obj.nickname === "string" && obj.nickname.trim() ? obj.nickname.trim() : null;
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : null;
  const avatarUrl =
    typeof obj.avatar === "string" && obj.avatar.trim()
      ? obj.avatar.trim()
      : typeof obj.avatarUrl === "string" && obj.avatarUrl.trim()
        ? obj.avatarUrl.trim()
        : null;

  const displayName =
    rawDisplayName || nickname || name || username || emailAlias || email || providerSubject;
  const handle = username || emailAlias;

  return {
    providerSubject,
    displayName,
    handle,
    email,
    avatarUrl,
    rawProfile: {
      userId: providerSubject,
      displayName: rawDisplayName,
      username,
      nickname,
      name,
      emailAlias,
      email,
      avatarUrl
    }
  };
}

export type UpsertSsoUserFn = (user: ParsedCoworkSsoUser) => Promise<{
  id: string;
  displayName: string;
  handle: string | null;
  email: string | null;
  avatarUrl: string | null;
  role: "player" | "creator" | "admin";
}>;

async function defaultUpsertCoworkSsoUser(
  pool: Pool,
  sso: ParsedCoworkSsoUser
): Promise<{
  id: string;
  displayName: string;
  handle: string | null;
  email: string | null;
  avatarUrl: string | null;
  role: "player" | "creator" | "admin";
}> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existingIdentity = await client.query<{ user_id: string }>(
      `
        SELECT user_id
        FROM user_identities
        WHERE provider = 'cowork_sso' AND provider_subject = $1
        FOR UPDATE
      `,
      [sso.providerSubject]
    );

    let userId = existingIdentity.rows[0]?.user_id ?? null;
    if (!userId && sso.email) {
      const byEmail = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE lower(email) = lower($1) AND status <> 'deleted' LIMIT 1`,
        [sso.email]
      );
      userId = byEmail.rows[0]?.id ?? null;
    }

    let createdFreshUserId: string | null = null;
    if (!userId) {
      const inserted = await client.query<{ id: string }>(
        `
          INSERT INTO users (role, display_name, handle, email, avatar_url, last_seen_at)
          VALUES ('player', $1, $2, $3, $4, now())
          RETURNING id
        `,
        [sso.displayName, sso.handle, sso.email, sso.avatarUrl]
      );
      userId = inserted.rows[0]?.id ?? null;
      createdFreshUserId = userId;
      if (!userId) {
        throw new Error("Failed to provision SSO user");
      }
    }

    const identityRes = await client.query<{ user_id: string }>(
      `
        INSERT INTO user_identities (
          user_id,
          provider,
          provider_subject,
          provider_email,
          profile_jsonb
        )
        VALUES ($1::uuid, 'cowork_sso', $2, $3, $4::jsonb)
        ON CONFLICT (provider, provider_subject) DO UPDATE
        SET provider_email = EXCLUDED.provider_email,
            profile_jsonb = EXCLUDED.profile_jsonb,
            updated_at = now()
        RETURNING user_id
      `,
      [userId, sso.providerSubject, sso.email, JSON.stringify(sso.rawProfile)]
    );

    const winningUserId = identityRes.rows[0]?.user_id ?? userId;
    if (createdFreshUserId && winningUserId !== createdFreshUserId) {
      await client.query(`DELETE FROM users WHERE id = $1::uuid`, [createdFreshUserId]);
    }

    const userRes = await client.query<{
      id: string;
      status: string;
      display_name: string;
      handle: string | null;
      email: string | null;
      avatar_url: string | null;
      role: "player" | "creator" | "admin";
    }>(
      `
        UPDATE users
        SET display_name = $2,
            handle = COALESCE($3, handle),
            email = COALESCE($4, email),
            avatar_url = COALESCE($5, avatar_url),
            last_seen_at = now(),
            updated_at = now()
        WHERE id = $1::uuid
        RETURNING id, status, display_name, handle, email, avatar_url, role
      `,
      [winningUserId, sso.displayName, sso.handle, sso.email, sso.avatarUrl]
    );

    await client.query("COMMIT");

    const row = userRes.rows[0];
    if (!row) {
      throw new AppError("UNAUTHENTICATED", 401, "Failed to resolve authenticated user");
    }
    if (row.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "User account is not active");
    }

    return {
      id: row.id,
      displayName: row.display_name,
      handle: row.handle,
      email: row.email,
      avatarUrl: row.avatar_url,
      role: row.role
    };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error.
    }
    throw err;
  } finally {
    client.release();
  }
}

export class CoworkSsoAuthAdapter implements AuthPort {
  readonly authMode = "cowork_sso" as const;
  readonly supportedProviders = ["cowork_sso"];

  private readonly upsertUser: UpsertSsoUserFn;

  constructor(options: { pool?: Pool; upsertUser?: UpsertSsoUserFn }) {
    if (options.upsertUser) {
      this.upsertUser = options.upsertUser;
    } else if (options.pool) {
      const pool = options.pool;
      this.upsertUser = (sso) => defaultUpsertCoworkSsoUser(pool, sso);
    } else {
      throw new Error("CoworkSsoAuthAdapter requires either pool or upsertUser");
    }
  }

  async authenticate(headers: Headers): Promise<AuthenticatedPrincipal> {
    const rawHeader = headers.get("decrypted-userinfo");
    const parsed = parseCoworkUserinfoHeader(rawHeader);
    const dbUser = await this.upsertUser(parsed);

    return {
      userId: dbUser.id,
      displayName: dbUser.displayName,
      handle: dbUser.handle,
      email: dbUser.email,
      avatarUrl: dbUser.avatarUrl,
      role: dbUser.role,
      authMode: "cowork_sso"
    };
  }
}
