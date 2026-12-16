import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@new-novels/contracts": path.resolve(__dirname, "packages/contracts/src/index.ts"),
      "@new-novels/ports": path.resolve(__dirname, "packages/ports/src/index.ts"),
      "@new-novels/domain": path.resolve(__dirname, "packages/domain/src/index.ts"),
      "@new-novels/sdk": path.resolve(__dirname, "packages/sdk/src/index.ts"),
      "@new-novels/adapters-cowork": path.resolve(__dirname, "packages/adapters-cowork/src/index.ts"),
      "@new-novels/adapters-cloud": path.resolve(__dirname, "packages/adapters-cloud/src/index.ts"),
      "@new-novels/api-core": path.resolve(__dirname, "apps/api-core/src/index.ts")
    }
  },
  test: {
    globals: true,
    fileParallelism: false,
    include: [
      "packages/*/tests/**/*.test.ts",
      "apps/*/tests/**/*.test.ts",
      "apps/*/tests/**/*.test.tsx",
      "e2e/**/*.test.ts"
    ],
    environmentMatchGlobs: [
      ["apps/web/tests/**/*.test.tsx", "jsdom"]
    ],
    testTimeout: 30000
  }
});
