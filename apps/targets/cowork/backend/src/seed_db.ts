import path from "node:path";
import { CoworkConfigAdapter } from "@new-novels/adapters-cowork";
import { createPgPool, seedCasesFromDir } from "@new-novels/api-core";

async function main() {
  const coworkRoot = path.resolve(__dirname, "..", "..");
  const seedDir = path.join(coworkRoot, "seed", "cases");
  const config = new CoworkConfigAdapter({ rootDir: coworkRoot });
  const pgConfig = config.getPostgresConfig();
  if (!pgConfig) {
    throw new Error(`[seed_db] db.properties not found under ${coworkRoot}`);
  }

  const pool = createPgPool(pgConfig, { applicationName: "new-novels-cowork-seed" });
  try {
    const res = await seedCasesFromDir(pool, seedDir, {
      logger: (msg) => console.log(msg)
    });
    console.log(
      `[seed_db] complete: total=${res.total} inserted=${res.inserted.length} skipped=${res.skipped.length}`
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[seed_db] failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
