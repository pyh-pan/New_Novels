import type { Pool } from "pg";
import { withTransaction } from "../pool";

export type UserStatus = "active" | "suspended" | "deleted";
export type UserRole = "player" | "creator" | "admin";
export type IdentityProvider =
  | "cowork_sso"
  | "email_password"
  | "google"
  | "github"
  | "apple"
  | "wechat";
export type ClientPlatform = "web" | "ios" | "android";

export interface UserRow {
  id: string;
  status: UserStatus;
  role: UserRole;
  displayName: string;
  handle: string | null;
  email: string | null;
  avatarUrl: string | null;
  passwordHash: string | null;
  preferences: Record<string, unknown>;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertExternalIdentityInput {
  provider: IdentityProvider;
  providerSubject: string;
  displayName: string;
  handle?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  profile?: Record<string, unknown>;
  defaultRole?: UserRole;
}

export interface RefreshSessionRow {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  clientPlatform: ClientPlatform;
  deviceId: string | null;
  userAgent: string | null;
  expiresAt: string;
  rotatedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface RawUserDbRow {
  id: string;
  status: UserStatus;
  role: UserRole;
  display_name: string;
  handle: string | null;
  email: string | null;
  avatar_url: string | null;
  password_hash: string | null;
  preferences_jsonb: Record<string, unknown>;
  last_seen_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface RawRefreshSessionDbRow {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  client_platform: ClientPlatform;
  device_id: string | null;
  user_agent: string | null;
  expires_at: Date;
  rotated_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

function mapUserRow(row: RawUserDbRow): UserRow {
  return {
    id: row.id,
    status: row.status,
    role: row.role,
    displayName: row.display_name,
    handle: row.handle,
    email: row.email,
    avatarUrl: row.avatar_url,
    passwordHash: row.password_hash,
    preferences: row.preferences_jsonb ?? {},
    lastSeenAt: row.last_seen_at ? row.last_seen_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

function mapRefreshSessionRow(row: RawRefreshSessionDbRow): RefreshSessionRow {
  return {
    id: row.id,
    userId: row.user_id,
    familyId: row.family_id,
    tokenHash: row.token_hash,
    clientPlatform: row.client_platform,
    deviceId: row.device_id,
    userAgent: row.user_agent,
    expiresAt: row.expires_at.toISOString(),
    rotatedAt: row.rotated_at ? row.rotated_at.toISOString() : null,
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
    createdAt: row.created_at.toISOString()
  };
}

export function createUsersRepo(pool: Pool) {
  return {
    /**
     * Idempotently provisions or updates a user + external identity (e.g. cowork_sso).
     * Always synchronizes latest displayName, email, avatarUrl, and last_seen_at.
     */
    async upsertExternalIdentity(input: UpsertExternalIdentityInput): Promise<UserRow> {
      const normalizedEmail = input.email?.trim() || null;
      const normalizedHandle = input.handle?.trim() || null;
      const normalizedAvatar = input.avatarUrl?.trim() || null;
      const profileJson = JSON.stringify(input.profile ?? {});

      return withTransaction(pool, async (client) => {
        const existingIdentity = await client.query<{ user_id: string }>(
          `
            SELECT user_id
            FROM user_identities
            WHERE provider = $1 AND provider_subject = $2
            FOR UPDATE
          `,
          [input.provider, input.providerSubject]
        );

        let userId = existingIdentity.rows[0]?.user_id ?? null;

        if (!userId && normalizedEmail) {
          const existingByEmail = await client.query<{ id: string }>(
            `
              SELECT id
              FROM users
              WHERE lower(email) = lower($1) AND status <> 'deleted'
              LIMIT 1
            `,
            [normalizedEmail]
          );
          userId = existingByEmail.rows[0]?.id ?? null;
        }

        let createdFreshUserId: string | null = null;
        if (!userId) {
          const insertedUser = await client.query<{ id: string }>(
            `
              INSERT INTO users (role, display_name, handle, email, avatar_url, last_seen_at)
              VALUES ($1, $2, $3, $4, $5, now())
              RETURNING id
            `,
            [
              input.defaultRole ?? "player",
              input.displayName,
              normalizedHandle,
              normalizedEmail,
              normalizedAvatar
            ]
          );
          userId = insertedUser.rows[0]?.id ?? null;
          createdFreshUserId = userId;
          if (!userId) {
            throw new Error("Failed to insert user row");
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
            VALUES ($1, $2, $3, $4, $5::jsonb)
            ON CONFLICT (provider, provider_subject) DO UPDATE
            SET provider_email = EXCLUDED.provider_email,
                profile_jsonb = EXCLUDED.profile_jsonb,
                updated_at = now()
            RETURNING user_id
          `,
          [userId, input.provider, input.providerSubject, normalizedEmail, profileJson]
        );

        const winningUserId = identityRes.rows[0]?.user_id ?? userId;

        if (createdFreshUserId && winningUserId !== createdFreshUserId) {
          await client.query(`DELETE FROM users WHERE id = $1`, [createdFreshUserId]);
        }

        const updatedUserRes = await client.query<RawUserDbRow>(
          `
            UPDATE users
            SET display_name = $2,
                handle = COALESCE($3, handle),
                email = COALESCE($4, email),
                avatar_url = COALESCE($5, avatar_url),
                last_seen_at = now(),
                updated_at = now()
            WHERE id = $1
            RETURNING *
          `,
          [winningUserId, input.displayName, normalizedHandle, normalizedEmail, normalizedAvatar]
        );

        const row = updatedUserRes.rows[0];
        if (!row) {
          throw new Error("Failed to reload user after identity upsert");
        }
        return mapUserRow(row);
      });
    },

    async getById(userId: string): Promise<UserRow | null> {
      const res = await pool.query<RawUserDbRow>(`SELECT * FROM users WHERE id = $1`, [userId]);
      const row = res.rows[0];
      return row ? mapUserRow(row) : null;
    },

    async getByEmail(email: string): Promise<UserRow | null> {
      const res = await pool.query<RawUserDbRow>(
        `SELECT * FROM users WHERE lower(email) = lower($1) AND status <> 'deleted' LIMIT 1`,
        [email]
      );
      const row = res.rows[0];
      return row ? mapUserRow(row) : null;
    },

    async createLocalUser(input: {
      email: string;
      displayName: string;
      passwordHash: string;
      handle?: string | null;
      role?: UserRole;
    }): Promise<UserRow> {
      return withTransaction(pool, async (client) => {
        const res = await client.query<RawUserDbRow>(
          `
            INSERT INTO users (role, display_name, handle, email, password_hash, last_seen_at)
            VALUES ($1, $2, $3, $4, $5, now())
            RETURNING *
          `,
          [
            input.role ?? "player",
            input.displayName,
            input.handle ?? null,
            input.email.trim().toLowerCase(),
            input.passwordHash
          ]
        );
        const row = res.rows[0];
        if (!row) {
          throw new Error("Failed to create local user");
        }
        await client.query(
          `
            INSERT INTO user_identities (user_id, provider, provider_subject, provider_email)
            VALUES ($1, 'email_password', $2, $2)
            ON CONFLICT (provider, provider_subject) DO NOTHING
          `,
          [row.id, row.email]
        );
        return mapUserRow(row);
      });
    },

    async createRefreshSession(input: {
      userId: string;
      familyId: string;
      tokenHash: string;
      clientPlatform: ClientPlatform;
      deviceId?: string | null;
      userAgent?: string | null;
      expiresAt: Date;
    }): Promise<RefreshSessionRow> {
      const res = await pool.query<RawRefreshSessionDbRow>(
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
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          RETURNING *
        `,
        [
          input.userId,
          input.familyId,
          input.tokenHash,
          input.clientPlatform,
          input.deviceId ?? null,
          input.userAgent ?? null,
          input.expiresAt
        ]
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error("Failed to insert refresh session");
      }
      return mapRefreshSessionRow(row);
    },

    async findRefreshSessionByHash(tokenHash: string): Promise<RefreshSessionRow | null> {
      const res = await pool.query<RawRefreshSessionDbRow>(
        `SELECT * FROM refresh_sessions WHERE token_hash = $1`,
        [tokenHash]
      );
      const row = res.rows[0];
      return row ? mapRefreshSessionRow(row) : null;
    },

    async revokeRefreshFamily(familyId: string): Promise<number> {
      const res = await pool.query(
        `
          UPDATE refresh_sessions
          SET revoked_at = COALESCE(revoked_at, now())
          WHERE family_id = $1 AND revoked_at IS NULL
        `,
        [familyId]
      );
      return res.rowCount ?? 0;
    }
  };
}

export type UsersRepo = ReturnType<typeof createUsersRepo>;
