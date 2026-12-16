import type { Pool } from "pg";
import { createAccusationsRepo } from "./repos/accusations-repo";
import { createAuditRepo } from "./repos/audit-repo";
import { createCasesRepo } from "./repos/cases-repo";
import { createNotesRepo } from "./repos/notes-repo";
import { createSavesRepo } from "./repos/saves-repo";
import { createStudioRepo } from "./repos/studio-repo";
import { createTurnsRepo } from "./repos/turns-repo";
import { createUsersRepo } from "./repos/users-repo";

export function createRepositories(pool: Pool) {
  return {
    users: createUsersRepo(pool),
    cases: createCasesRepo(pool),
    saves: createSavesRepo(pool),
    turns: createTurnsRepo(pool),
    notes: createNotesRepo(pool),
    accusations: createAccusationsRepo(pool),
    studio: createStudioRepo(pool),
    audit: createAuditRepo(pool)
  };
}

export type Repositories = ReturnType<typeof createRepositories>;

export * from "./repos/users-repo";
export * from "./repos/cases-repo";
export * from "./repos/saves-repo";
export * from "./repos/turns-repo";
export * from "./repos/notes-repo";
export * from "./repos/accusations-repo";
export * from "./repos/studio-repo";
export * from "./repos/audit-repo";
