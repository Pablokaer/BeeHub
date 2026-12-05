import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MODELS, USER_FIELDS } from "@/server/account-export-policy";
import { required } from "@/lib/invariant";

/** Model name -> field names, read straight from the Prisma schema. */
function schemaModels(): Map<string, string[]> {
  const schema = readFileSync(path.resolve(import.meta.dirname, "../../prisma/schema.prisma"), "utf8");
  const models = new Map<string, string[]>();
  for (const [, name, body] of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const fields = required(body, "model body")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//") && !line.startsWith("@@"))
      .map((line) => required(line.split(/\s+/)[0], "field name"));
    models.set(required(name, "model name"), fields);
  }
  return models;
}

const sorted = (xs: Iterable<string>) => [...xs].sort();

describe("account export policy", () => {
  const models = schemaModels();

  it("parses the schema", () => {
    expect(models.size).toBeGreaterThan(30);
    expect(models.get("User")).toContain("passwordHash");
  });

  it("has an export decision for every model", () => {
    // A failure here means a model was added (or removed): decide in src/server/account-export-policy.ts
    // whether exportAccountData includes it, and why not if it doesn't.
    expect(sorted(Object.keys(MODELS))).toEqual(sorted(models.keys()));
  });

  it("has an export decision for every User field", () => {
    expect(sorted(Object.keys(USER_FIELDS))).toEqual(sorted(models.get("User")!));
  });

  it("gives a reason for every exclusion and keeps secrets out", () => {
    for (const decision of [...Object.values(MODELS), ...Object.values(USER_FIELDS)]) {
      if ("exclude" in decision) expect(decision.exclude.length).toBeGreaterThan(10);
    }
    expect(USER_FIELDS.passwordHash).toHaveProperty("exclude");
    expect(USER_FIELDS.authTokens).toHaveProperty("exclude");
    expect(MODELS.AuthToken).toHaveProperty("exclude");
  });
});
