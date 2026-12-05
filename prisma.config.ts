import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    // Not `env("DATABASE_URL")`, which throws when the variable is unset: `prisma generate`
    // (run by `postinstall`) needs no database, so `npm ci` must work without a .env file.
    // Commands that do connect (migrate, db seed) still fail clearly without a URL.
    url: process.env.DATABASE_URL ?? "",
  },
});
