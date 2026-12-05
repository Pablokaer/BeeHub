import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    // Migrations need DDL rights the app role should not have: point MIGRATION_DATABASE_URL at the
    // migration role (README "Database roles"). Without it the CLI uses DATABASE_URL.
    // Not `env("DATABASE_URL")`, which throws when the variable is unset: `prisma generate`
    // (run by `postinstall`) needs no database, so `npm ci` must work without a .env file.
    // Commands that do connect (migrate, db seed) still fail clearly without a URL.
    url: process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL || "",
  },
});
