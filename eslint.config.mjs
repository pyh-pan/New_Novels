import js from "@eslint/js";
import boundaries from "eslint-plugin-boundaries";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      ".archify/**",
      ".od-skills/**",
      "prototypes/**",
      "skills/**",
      "cases/**",
      "apps/targets/cowork/seed/**",
      "apps/targets/cowork/frontend/dist/**",
      "apps/targets/cowork/backend/dist/**"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        URL: "readonly"
      }
    }
  },
  {
    plugins: {
      boundaries
    },
    settings: {
      "boundaries/include": ["packages/**/*", "apps/**/*"],
      "boundaries/elements": [
        { type: "contracts", pattern: "packages/contracts/*" },
        { type: "ports", pattern: "packages/ports/*" },
        { type: "domain", pattern: "packages/domain/*" },
        { type: "sdk", pattern: "packages/sdk/*" },
        { type: "adapters-cowork", pattern: "packages/adapters-cowork/*" },
        { type: "adapters-cloud", pattern: "packages/adapters-cloud/*" },
        { type: "api-core", pattern: "apps/api-core/*" },
        { type: "web", pattern: "apps/web/*" },
        { type: "target-cowork", pattern: "apps/targets/cowork/*" },
        { type: "target-cloud", pattern: "apps/targets/cloud/*" }
      ]
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "error",
      "boundaries/element-types": [
        "error",
        {
          default: "disallow",
          rules: [
            { from: ["contracts"], allow: ["contracts"] },
            { from: ["ports"], allow: ["contracts", "ports"] },
            { from: ["domain"], allow: ["contracts", "domain"] },
            { from: ["sdk"], allow: ["contracts", "sdk"] },
            { from: ["adapters-cowork"], allow: ["contracts", "ports", "adapters-cowork"] },
            { from: ["adapters-cloud"], allow: ["contracts", "ports", "adapters-cloud"] },
            { from: ["api-core"], allow: ["contracts", "ports", "domain", "api-core"] },
            { from: ["web"], allow: ["contracts", "sdk", "web"] },
            {
              from: ["target-cowork"],
              allow: ["contracts", "ports", "domain", "adapters-cowork", "api-core", "target-cowork"]
            },
            {
              from: ["target-cloud"],
              allow: ["contracts", "ports", "domain", "adapters-cloud", "api-core", "target-cloud"]
            }
          ]
        }
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name='PORT']",
          message: "Use APP_PORT instead of raw process.env.PORT (CoWork Guard contract)."
        },
        {
          selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name='HOSTNAME']",
          message: "Use APP_HOSTNAME instead of raw process.env.HOSTNAME (CoWork Guard contract)."
        }
      ]
    }
  }
);
