import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Pages, actions and route handlers must reach the database through src/server services (docs/ARCHITECTURE.md).
const eslint = new ESLint({ cwd: process.cwd() });
async function restrictedImports(code: string, filePath: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages.filter((m) => m.ruleId === "@typescript-eslint/no-restricted-imports").length;
}

describe("database access boundary", () => {
  it("rejects runtime database client imports in src/app", async () => {
    for (const source of ["@/server/db", "../../server/db", "@/generated/prisma/client", "@/generated/prisma/internal/class", "@prisma/client"]) {
      expect(await restrictedImports(`import { db } from "${source}";\nexport const x = db;\n`, "src/app/(app)/example/page.tsx")).toBe(1);
    }
  });

  it("allows type-only imports and Prisma enums in src/app", async () => {
    const code = `import type { Db } from "@/server/db";\nimport type { Profile } from "@/generated/prisma/client";\nimport { OpportunityStatus } from "@/generated/prisma/enums";\nexport type X = Db | Profile;\nexport const y = OpportunityStatus;\n`;
    expect(await restrictedImports(code, "src/app/api/example/route.ts")).toBe(0);
  });

  it("allows services in src/server to use the client", async () => {
    expect(await restrictedImports(`import { db } from "./db";\nexport const x = db;\n`, "src/server/example.ts")).toBe(0);
  });
}, 60_000);
