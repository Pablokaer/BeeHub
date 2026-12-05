import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { BUNDLE_OPTIONS, ENTRY_POINTS } from "../../scripts/build-worker.mjs";

// The worker image ships only dist/ and production node_modules (no sources, no tsx). The operator commands
// production needs (the first-admin bootstrap, the incident and key-rotation scripts) must therefore be
// bundled into dist/ by build-worker.mjs.
const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const entries: { out: string; in: string }[] = ENTRY_POINTS;

describe("scripts/build-worker.mjs", () => {
  it("bundles the worker and the operator commands", () => {
    expect(entries).toEqual(
      expect.arrayContaining([
        { out: "worker", in: "scripts/worker.ts" },
        { out: "admin-bootstrap", in: "scripts/admin/bootstrap.ts" },
        { out: "sign-out-everyone", in: "scripts/security/sign-out-everyone.ts" },
        { out: "reencrypt-two-factor", in: "scripts/security/reencrypt-two-factor.ts" },
      ]),
    );
  });

  it.each(entries)("bundles $in without the TypeScript sources at run time", async (entry) => {
    const result = await build({
      ...BUNDLE_OPTIONS,
      absWorkingDir: root,
      entryPoints: [path.join(root, entry.in)],
      outfile: `dist/${entry.out}.cjs`,
      write: false,
      logLevel: "silent",
    });
    expect(result.errors).toEqual([]);
    const code = result.outputFiles![0]!.text;
    // Only npm packages stay external: no require() of a relative path or of the tsconfig "@/" alias.
    expect(code).not.toMatch(/require\(["'](\.{1,2}\/|@\/)/);
  }, 60_000);

  it("ships dist/ in the worker image", () => {
    const dockerfile = read("Dockerfile");
    const worker = dockerfile.slice(dockerfile.indexOf("AS worker"), dockerfile.indexOf("AS runner"));
    expect(worker).toContain("COPY --from=build /app/dist ./dist");
    expect(dockerfile).toContain("npm run build:worker");
  });

  it("documents the bundled bootstrap, not npm or tsx inside the image", () => {
    for (const doc of ["docs/deploy/vps.md", "docs/deploy.md", "docs/PRODUCTION.md"]) {
      const text = read(doc);
      expect(text, doc).toContain("dist/admin-bootstrap.cjs");
      expect(text, doc).not.toMatch(/worker npm run admin:bootstrap/);
    }
  });

  it("documents the bundled ops scripts, not a checkout with npm ci", () => {
    const runbooks: Record<string, string[]> = {
      "docs/deploy/vps.md": ["dist/sign-out-everyone.cjs", "dist/reencrypt-two-factor.cjs"],
      "docs/PRODUCTION.md": ["dist/reencrypt-two-factor.cjs"],
      "docs/ops/incident-response.md": ["dist/sign-out-everyone.cjs", "dist/reencrypt-two-factor.cjs"],
    };
    for (const [doc, bundles] of Object.entries(runbooks)) {
      const text = read(doc);
      for (const bundle of bundles) expect(text, doc).toContain(bundle);
      expect(text, doc).toContain("run --rm --no-deps worker node --conditions=react-server dist/");
      expect(text, doc).not.toMatch(/npm ci --include=dev/);
    }
  });
});
