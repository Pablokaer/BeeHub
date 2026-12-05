import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { blockUser } from "@/server/social/graph";
import { setUserTags, TagUsageChanges } from "@/server/tags";
import { searchPeople } from "@/server/search";
import { createUser, resetDb, setSkills, viewerOf } from "../helpers";
import { required } from "@/lib/invariant";

const ids = (r: { items: { id: string }[] }) => r.items.map((u) => u.id);
const sorted = (list: string[]) => [...list].sort();
const vector = async (userId: string) =>
  (await db.$queryRaw<{ v: string }[]>`SELECT "searchVector"::text AS v FROM "Profile" WHERE "userId" = ${userId}`)[0]?.v ?? "";

describe("PERF-11: full-text people search", () => {
  beforeEach(resetDb);

  it("keeps the weighted search vector current through the triggers", async () => {
    const ana = await createUser({ name: "Ana Souza", username: "ana-dev" });
    // Username (with and without separators) and display name weigh A.
    expect(await vector(ana.id)).toMatch(/'anadev':\d+A/);
    expect(await vector(ana.id)).toMatch(/'souza':\d+A/);

    await setSkills(ana, ["Next.js"], { headline: "Frontend lead", bio: "Building climate/energy dashboards", interests: ["Open Source"] });
    // Tag names and slugs weigh B, headline and bio C.
    expect(await vector(ana.id)).toMatch(/'nextjs':\d+B/);
    expect(await vector(ana.id)).toMatch(/'opensource':\d+B/);
    expect(await vector(ana.id)).toMatch(/'frontend':\d+C/);
    expect(await vector(ana.id)).toMatch(/'energy':\d+C/);

    const usage = new TagUsageChanges();
    await setUserTags(ana.id, "SKILL", [], db, usage);
    await usage.apply();
    expect(await vector(ana.id)).not.toContain("'nextjs'");
    expect(await vector(ana.id)).toContain("'opensource'");

    await db.profile.update({ where: { userId: ana.id }, data: { displayName: "Ana Lima" } });
    expect(await vector(ana.id)).not.toContain("'souza'");
    expect(await vector(ana.id)).toMatch(/'lima':\d+A/);

    await db.user.update({ where: { id: ana.id }, data: { username: "ana-codes" } });
    expect(await vector(ana.id)).toContain("'anacodes'");
    expect(await vector(ana.id)).not.toContain("'anadev'");
  });

  it("matches every term as a word prefix across username, name, tags, headline and bio", async () => {
    const viewer = await createUser();
    const rita = await createUser({ name: "Rita Reis", username: "rita-r" });
    const joao = await createUser({ name: "João Silva", username: "jsilva" });
    const maya = await createUser({ name: "Maya Chen", username: "mayac" });
    await setSkills(rita, ["React", "TypeScript"], { headline: "Product designer", location: "Lisbon" });
    await setSkills(joao, ["Next.js"], { bio: "I build data pipelines for climate research." });
    await setSkills(maya, ["Go"], { interests: ["Machine Learning"] });
    const v = viewerOf(viewer);
    const find = async (q: string) => sorted(ids(await searchPeople(v, { q })));

    expect(await find("rita")).toEqual([rita.id]);
    expect(await find("RIT")).toEqual([rita.id]); // prefix, case-insensitive
    expect(await find("rita-r")).toEqual([rita.id]); // username with its separator
    expect(await find("ritar")).toEqual([rita.id]); // username without it
    expect(await find("joão")).toEqual([joao.id]);
    expect(await find("typescript")).toEqual([rita.id]); // skill name
    expect(await find("nextjs")).toEqual([joao.id]); // skill slug without hyphens
    expect(await find("next.js")).toEqual([joao.id]);
    expect(await find("machine learn")).toEqual([maya.id]); // interest
    expect(await find("climate")).toEqual([joao.id]); // bio
    expect(await find("designer react")).toEqual([rita.id]); // every term, any field
    expect(await find("designer go")).toEqual([]);
    expect(await find("zzqx")).toEqual([]);
    expect(await find("--")).toEqual([]); // no words at all matches nobody
    // Terms shorter than two characters mean "no text filter", as before.
    expect((await searchPeople(v, { q: " a " })).items).toHaveLength(4);
  });

  it("keeps non-ASCII letters inside words under any database locale", async () => {
    // Under a C-locale database [[:alnum:]] knows only ASCII, so "João" used to split into "jo" and "o".
    // search_words now spells out its word characters, so even an explicit "C" collation keeps them.
    const words = async (text: string) =>
      (await db.$queryRaw<{ w: string; q: string }[]>`SELECT search_words(${text}::text COLLATE "C") AS w, search_prefix_query(${text}::text COLLATE "C")::text AS q`)[0];
    // Latin-1 capitals are lowercased too (to_tsvector lowercases only ASCII under a C locale).
    expect(await words("João Ávila-Müller, Ñandú & Co")).toEqual({
      w: "João ávila Müller ñandú Co",
      q: "'joão':* & 'ávila':* & 'müller':* & 'ñandú':* & 'co':*",
    });
    expect(await words("Łukasz Dvořák Σοφία Дмитрий 李小龍")).toMatchObject({ w: "Łukasz Dvořák Σοφία Дмитрий 李小龍" });
    // Punctuation outside ASCII still separates words.
    expect((await words("ana—bia “zé” · rui"))?.w).toBe("ana bia zé rui");

    const viewer = await createUser({ username: "viewer-one" });
    const joao = await createUser({ name: "JOÃO Gonçalves", username: "jgoncalves" });
    const jo = await createUser({ name: "Jo Otto", username: "jootto" });
    const v = viewerOf(viewer);
    const find = async (q: string) => sorted(ids(await searchPeople(v, { q })));
    expect(await vector(joao.id)).toMatch(/'joão':\d+A/);
    expect(await vector(joao.id)).toMatch(/'gonçalves':\d+A/);
    expect(await find("joão")).toEqual([joao.id]);
    expect(await find("João")).toEqual([joao.id]);
    expect(await find("gonç")).toEqual([joao.id]);
    expect(await find("jo")).toEqual(sorted([joao.id, jo.id]));
    expect(await find("otto")).toEqual([jo.id]);
  });

  it("finds usernames containing a single search word", async () => {
    const viewer = await createUser({ username: "viewer-two" });
    const silva = await createUser({ name: "Maria", username: "mariasilva-dev" });
    const other = await createUser({ name: "Silvana Costa", username: "scosta" });
    const v = viewerOf(viewer);
    const find = async (q: string) => sorted(ids(await searchPeople(v, { q })));
    // "silva" is a prefix of "Silvana" and inside the username "mariasilva-dev".
    expect(await find("silva")).toEqual(sorted([silva.id, other.id]));
    expect(await find("asilv")).toEqual([silva.id]);
    // Under three characters, and with several words, only word prefixes count.
    expect(await find("ia")).toEqual([]);
    expect(await find("asilv maria")).toEqual([]);
    expect(await find("maria dev")).toEqual([silva.id]);
    // Privacy rules still apply to username matches.
    await db.profile.update({ where: { userId: silva.id }, data: { searchable: false } });
    expect(await find("asilv")).toEqual([]);
  });

  it("combines text with filters and pages by most recently updated profile", async () => {
    const viewer = await createUser();
    const people = [];
    for (let i = 0; i < 21; i++) {
      const u = await createUser({ name: `Climate Person ${i}` });
      await setSkills(u, i % 2 ? ["Rust"] : ["Python"], { location: i < 3 ? "Lisbon, PT" : "Porto", availability: i === 0 ? ["OPEN_TO_PAID_WORK"] : [], experienceLevel: i === 1 ? "SENIOR" : undefined, languages: i === 2 ? ["Portuguese"] : [] });
      await db.profile.update({ where: { userId: u.id }, data: { updatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)) } });
      people.push(u);
    }
    const v = viewerOf(viewer);
    const newestFirst = [...people].reverse().map((u) => u.id);

    const p1 = await searchPeople(v, { q: "climate" });
    expect(p1).toMatchObject({ page: 1, hasMore: true });
    expect(ids(p1)).toEqual(newestFirst.slice(0, 20));
    const p2 = await searchPeople(v, { q: "climate", cursor: required(p1.nextCursor, "next page cursor") });
    expect(p2.page).toBe(2);
    expect(p2.nextCursor).toBeNull();
    expect(p2.hasMore).toBe(false);
    expect(ids(p2)).toEqual(newestFirst.slice(20));

    expect((await searchPeople(v, { q: "climate", skills: ["rust"] })).items).toHaveLength(10);
    expect(ids(await searchPeople(v, { q: "climate", location: "lisbon" }))).toEqual([people[2]?.id, people[1]?.id, people[0]?.id]);
    expect(ids(await searchPeople(v, { location: "100%" }))).toEqual([]); // LIKE characters are literal
    expect(ids(await searchPeople(v, { availability: ["OPEN_TO_PAID_WORK"] }))).toEqual([people[0]?.id]);
    expect(ids(await searchPeople(v, { experience: ["SENIOR", "EXPERT"] }))).toEqual([people[1]?.id]);
    expect(ids(await searchPeople(v, { language: "Portuguese" }))).toEqual([people[2]?.id]);
    expect(ids(await searchPeople(v, { interests: ["rust"] }))).toEqual([]); // a skill is not an interest
  });

  it("applies the privacy rules", async () => {
    const viewer = await createUser();
    const visible = await createUser({ name: "Orbit Visible" });
    const membersOnly = await createUser({ name: "Orbit Members" });
    const unsearchable = await createUser({ name: "Orbit Hidden" });
    const blocked = await createUser({ name: "Orbit Blocked" });
    const suspended = await createUser({ name: "Orbit Suspended" });
    const pendingDeletion = await createUser({ name: "Orbit Leaving" });
    const hiddenLocation = await createUser({ name: "Orbit Somewhere" });
    await db.profile.update({ where: { userId: membersOnly.id }, data: { visibility: "MEMBERS" } });
    await db.profile.update({ where: { userId: unsearchable.id }, data: { searchable: false } });
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
    // An account pending deletion is DEACTIVATED during its grace period.
    await db.user.update({ where: { id: pendingDeletion.id }, data: { status: "DEACTIVATED", deletionScheduledFor: new Date(Date.now() + 86_400_000) } });
    await db.profile.update({ where: { userId: hiddenLocation.id }, data: { location: "Lisbon", showLocation: false } });
    await blockUser(viewerOf(viewer), blocked.id);

    expect(sorted(ids(await searchPeople(viewerOf(viewer), { q: "orbit" })))).toEqual(sorted([visible.id, membersOnly.id, hiddenLocation.id]));
    // Signed-out visitors see public profiles only and are not subject to the viewer's blocks.
    expect(sorted(ids(await searchPeople(null, { q: "orbit" })))).toEqual(sorted([visible.id, blocked.id, hiddenLocation.id]));
    expect((await searchPeople(viewerOf(viewer), { location: "Lisbon" })).items).toHaveLength(0);
  });
});
