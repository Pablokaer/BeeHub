import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  // Application and tooling code uses an explicit check (or src/lib/invariant.ts) instead of `!`,
  // so a broken assumption fails with a clear message. Tests keep `!` where an assertion precedes it.
  {
    files: ["src/**", "scripts/**", "docs/**"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "error",
    },
  },
  // Architecture rule (docs/ARCHITECTURE.md): pages, actions and route handlers reach the
  // database only through services in src/server. Type-only imports stay allowed.
  {
    files: ["src/app/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", {
        patterns: [{
          // Covers the "@/..." aliases and relative paths alike.
          group: ["**/server/db", "**/generated/prisma/client", "**/generated/prisma/internal/**", "@prisma/client"],
          message: "Call a service in src/server instead of using the database client from src/app (type-only imports are fine).",
          allowTypeImports: true,
        }],
      }],
    },
  },
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "src/generated/**",
    "test-results/**",
    "playwright-report/**",
  ]),
]);

export default eslintConfig;
