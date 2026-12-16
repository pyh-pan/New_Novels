import path from "node:path";
import { CoworkConfigAdapter } from "@new-novels/adapters-cowork";
import { runInitDb } from "@new-novels/api-core";

async function main() {
  const coworkRoot = path.resolve(__dirname, "..", "..");
  const config = new CoworkConfigAdapter({ rootDir: coworkRoot });
  const pgConfig = config.getPostgresConfig();
  if (!pgConfig) {
    throw new Error(`[init_db] db.properties not found under ${coworkRoot}`);
  }

  const result = await runInitDb(pgConfig, {
    logger: (msg) => console.log(msg)
  });

  console.log(
    `[init_db] complete: tablesCreated=${result.tablesCreated.length} tablesSkipped=${result.tablesSkipped.length} indexesCreated=${result.indexesCreated.length}`
  );
}

main().catch((err) => {
  console.error("[init_db] failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
