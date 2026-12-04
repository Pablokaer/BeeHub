import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    // Migrations need DDL rights the app role should not have: point MIGRATION_DATABASE_URL at the
    // migration role (README "Database roles"). Without it the CLI uses DATABASE_URL.
    url: process.env.MIGRATION_DATABASE_URL?.trim() || env("DATABASE_URL"),
  },
});
