#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();
const outDir = path.join(repoRoot, ".archify", "ci-verify-arch");
const archifyBin = path.resolve(
  process.env.HOME || "",
  ".agents/skills/archify/bin/archify.mjs"
);

if (!fs.existsSync(archifyBin)) {
  console.log("[verify:arch] archify CLI not installed at", archifyBin, "— skipping.");
  process.exit(0);
}

fs.rmSync(outDir, { recursive: true, force: true });
const stdout = execFileSync(
  process.execPath,
  [
    archifyBin,
    "code-analysis",
    "prepare",
    repoRoot,
    "--out",
    outDir,
    "--config",
    path.join(repoRoot, "archify.config.json"),
    "--locale",
    "zh-CN"
  ],
  { encoding: "utf8" }
);

const parsed = JSON.parse(stdout.trim());
const counts = parsed?.summary?.counts ?? {};
const leads = Array.isArray(parsed?.summary?.leads) ? parsed.summary.leads : [];
const cycles = leads.filter((item) =>
  String(item?.code ?? "").includes("cycle")
);
console.log(
  `[verify:arch] analyzed=${parsed?.summary?.coverage?.files?.analyzed ?? "?"} error=${counts.error ?? 0} warning=${counts.warning ?? 0} cycles=${cycles.length} html=${parsed?.html ?? ""}`
);
if ((counts.error ?? 0) > 0 || cycles.length > 0) {
  console.error("[verify:arch] FAIL: architectural errors or cycles detected:");
  console.error(JSON.stringify(leads.filter((l) => l.severity === "error" || String(l.code).includes("cycle")), null, 2));
  process.exit(1);
}
console.log("[verify:arch] PASS: 0 architectural errors, 0 dependency cycles.");
