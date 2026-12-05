import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectAdvisories, evaluate } from "../../scripts/security/audit-gate.mjs";

// Shape of `npm audit --json` (v2): advisories are the objects under `via`; strings are inherited problems.
const report = {
  auditReportVersion: 2,
  vulnerabilities: {
    "cross-spawn": {
      name: "cross-spawn",
      severity: "critical",
      via: [
        { source: 1, name: "cross-spawn", title: "Command injection", url: "https://github.com/advisories/GHSA-ghv9-86vm-4v8m", severity: "critical" },
        { source: 2, name: "cross-spawn", title: "Argument injection", url: "https://github.com/advisories/GHSA-m6qr-m48x-3xhh", severity: "high" },
      ],
    },
    minimatch: {
      name: "minimatch",
      severity: "moderate",
      via: [{ source: 3, name: "minimatch", title: "escape()", url: "https://github.com/advisories/GHSA-c859-jr93-m5j4", severity: "moderate" }],
    },
    eslint: { name: "eslint", severity: "critical", via: ["cross-spawn"] },
  },
};

const entry = (id: string, pkg: string, expires = "2027-03-04") => ({ id, package: pkg, reason: "triaged", expires });

describe("collectAdvisories", () => {
  it("returns each advisory once, ignoring inherited entries", () => {
    expect(collectAdvisories(report).map((a) => `${a.id} ${a.package} ${a.severity}`)).toEqual([
      "GHSA-ghv9-86vm-4v8m cross-spawn critical",
      "GHSA-m6qr-m48x-3xhh cross-spawn high",
      "GHSA-c859-jr93-m5j4 minimatch moderate",
    ]);
  });

  it("throws when npm audit itself failed", () => {
    expect(() => collectAdvisories({ error: { summary: "ENOLOCK" } })).toThrow(/ENOLOCK/);
    expect(() => collectAdvisories({})).toThrow(/vulnerabilities/);
  });
});

describe("evaluate", () => {
  const advisories = collectAdvisories(report);

  it("blocks high and critical advisories that are not allowlisted, but not moderate ones", () => {
    const result = evaluate(advisories, [], "2026-12-04");
    expect(result.ok).toBe(false);
    expect(result.blocking.map((a) => a.id)).toEqual(["GHSA-ghv9-86vm-4v8m", "GHSA-m6qr-m48x-3xhh"]);
  });

  it("passes when every high or critical advisory is allowlisted, and reports stale entries", () => {
    const allowlist = [entry("GHSA-ghv9-86vm-4v8m", "cross-spawn"), entry("GHSA-m6qr-m48x-3xhh", "cross-spawn"), entry("GHSA-xxxx-xxxx-xxxx", "gone")];
    const result = evaluate(advisories, allowlist, "2026-12-04");
    expect(result.ok).toBe(true);
    expect(result.allowed).toHaveLength(2);
    expect(result.stale.map((e) => e.package)).toEqual(["gone"]);
  });

  it("matches on the package too, so an allowlisted id does not cover another package", () => {
    const result = evaluate(advisories, [entry("GHSA-ghv9-86vm-4v8m", "other"), entry("GHSA-m6qr-m48x-3xhh", "cross-spawn")], "2026-12-04");
    expect(result.blocking.map((a) => a.id)).toEqual(["GHSA-ghv9-86vm-4v8m"]);
  });

  it("fails once an entry has expired, and counts it as not allowlisted", () => {
    const allowlist = [entry("GHSA-ghv9-86vm-4v8m", "cross-spawn", "2026-12-03"), entry("GHSA-m6qr-m48x-3xhh", "cross-spawn")];
    const result = evaluate(advisories, allowlist, "2026-12-04");
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toMatch(/expired on 2026-12-03/);
    expect(result.blocking.map((a) => a.id)).toEqual(["GHSA-ghv9-86vm-4v8m"]);
    // The expiry day itself still counts.
    expect(evaluate(advisories, allowlist.map((e) => ({ ...e, expires: "2026-12-04" })), "2026-12-04").ok).toBe(true);
  });

  it("rejects entries without a reason or with a malformed date", () => {
    const result = evaluate([], [{ ...entry("GHSA-ghv9-86vm-4v8m", "cross-spawn"), reason: " " }, entry("GHSA-m6qr-m48x-3xhh", "cross-spawn", "04/03/2027")], "2026-12-04");
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toMatch(/missing `reason`/);
    expect(result.errors.join("\n")).toMatch(/invalid `expires`/);
  });
});

it("the committed allowlist is well formed", () => {
  const { advisories } = JSON.parse(readFileSync(".github/audit-allowlist.json", "utf8"));
  // Only shape errors matter here; expiry is checked by CI against the real date.
  const result = evaluate([], advisories, "0000-01-01");
  expect(result.errors).toEqual([]);
  for (const e of advisories) expect(e.id).toMatch(/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/);
});
