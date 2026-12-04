import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  deleteEducation,
  deleteExperience,
  getOwnProfileCard,
  getPrivacySettings,
  getProfileForEdit,
  getPublicProfile,
  profileCompleteness,
  updatePrivacy,
  upsertEducation,
  upsertExperience,
} from "@/server/profiles";
import { createProject } from "@/server/projects";
import { follow, respondToConnectionRequest, sendConnectionRequest } from "@/server/social/graph";
import { createUser, resetDb, setSkills, viewerOf } from "../helpers";

const privacy = { visibility: "PUBLIC" as const, showLocation: true, connectionsVisible: "EVERYONE" as const, messagePermission: "EVERYONE" as const, followApproval: false, searchable: true };
const project = (slug: string, visibility: "PUBLIC" | "PRIVATE") => ({
  name: `Project ${slug}`, slug, summary: "A project used by the profile tests.", category: "WEB" as const, stage: "IDEA" as const,
  visibility, isOpenSource: false, acceptsBeginners: false, tech: [], topics: [],
});

describe("profiles", () => {
  beforeEach(resetDb);

  it("shows the full public profile, respecting privacy settings", async () => {
    const ana = await createUser({ name: "Ana Souza", username: "ana" });
    const bea = await createUser({ username: "bea" });
    const cid = await createUser({ username: "cid" });
    await setSkills(ana, ["React"], { interests: ["Education"], headline: "Frontend dev", location: "Lisbon" });
    await createProject(ana, project("ana-public", "PUBLIC"));
    await createProject(ana, project("ana-private", "PRIVATE"));
    for (const u of [bea, cid]) {
      await sendConnectionRequest(u, ana.id);
      await respondToConnectionRequest(ana, u.id, true);
    }
    await sendConnectionRequest(bea, cid.id);
    await respondToConnectionRequest(cid, bea.id, true);
    await follow(bea, { userId: ana.id });

    const asBea = (await getPublicProfile(viewerOf(bea), "ana"))!;
    if (asBea.restricted) throw new Error("expected a full profile");
    expect(asBea).toMatchObject({ isSelf: false, displayName: "Ana Souza", headline: "Frontend dev", location: "Lisbon", connectionCount: 2, followerCount: 1 });
    expect(asBea.skills.map((s) => s.name)).toEqual(["React"]);
    expect(asBea.interests.map((s) => s.name)).toEqual(["Education"]);
    expect(asBea.projectsCreated.map((m) => m.project.slug)).toEqual(["ana-public"]);
    expect(asBea.mutual.count).toBe(1);

    const own = (await getPublicProfile(viewerOf(ana), "ana"))!;
    if (own.restricted) throw new Error("expected a full profile");
    expect(own.isSelf).toBe(true);
    expect(own.projectsCreated).toHaveLength(2);

    // Hidden location and connections; members-only profiles are restricted for visitors.
    await updatePrivacy(ana, { ...privacy, visibility: "MEMBERS", showLocation: false, connectionsVisible: "ONLY_ME" });
    const hidden = (await getPublicProfile(viewerOf(bea), "ana"))!;
    if (hidden.restricted) throw new Error("expected a full profile");
    expect(hidden.location).toBeNull();
    expect(hidden.connectionCount).toBeNull();
    expect(await getPublicProfile(null, "ana")).toMatchObject({ restricted: true, displayName: "Ana Souza" });
    expect(await getPublicProfile(null, "nobody")).toBeNull();
  });

  it("returns the own profile card, the edit form data and the privacy settings", async () => {
    const ana = await createUser({ name: "Ana Souza", username: "ana" });
    await setSkills(ana, ["React", "TypeScript"], { interests: ["Climate"] });
    const card = await getOwnProfileCard(ana);
    expect(card).toMatchObject({ username: "ana", displayName: "Ana Souza", connections: 0, followers: 0, following: 0 });
    const edit = await getProfileForEdit(ana);
    expect(edit.skills.sort()).toEqual(["React", "TypeScript"]);
    expect(edit.interests).toEqual(["Climate"]);
    expect(edit.links).toEqual([]);
    expect(await getPrivacySettings(ana)).toMatchObject({ visibility: "PUBLIC", followApproval: false });
  });

  it("accepts pending follow requests when approval is turned off", async () => {
    const ana = await createUser({ username: "ana" });
    const bea = await createUser({ username: "bea" });
    await updatePrivacy(ana, { ...privacy, followApproval: true });
    await follow(bea, { userId: ana.id });
    expect((await db.follow.findFirstOrThrow({ where: { userId: ana.id } })).status).toBe("PENDING");
    await updatePrivacy(ana, privacy);
    expect((await db.follow.findFirstOrThrow({ where: { userId: ana.id } })).status).toBe("ACTIVE");
  });

  it("adds, edits and deletes experience and education entries", async () => {
    const ana = await createUser({ username: "ana" });
    const bea = await createUser({ username: "bea" });
    await upsertExperience(ana, { title: "Engineer", company: "Acme", startDate: new Date("2024-01-01") });
    const exp = await db.experience.findFirstOrThrow({ where: { userId: ana.id } });
    await upsertExperience(ana, { id: exp.id, title: "Senior Engineer", company: "Acme", location: "Remote", startDate: new Date("2024-01-01"), endDate: new Date("2025-01-01") });
    expect((await db.experience.findUniqueOrThrow({ where: { id: exp.id } })).title).toBe("Senior Engineer");
    // Someone else's entry looks missing.
    await expect(upsertExperience(bea, { id: exp.id, title: "Hijack", company: "X", startDate: new Date() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await deleteExperience(bea, exp.id);
    expect(await db.experience.count()).toBe(1);
    await deleteExperience(ana, exp.id);
    expect(await db.experience.count()).toBe(0);

    await upsertEducation(ana, { school: "University of Lisbon", degree: "BSc", startYear: 2018, endYear: 2021 });
    const edu = await db.education.findFirstOrThrow({ where: { userId: ana.id } });
    await upsertEducation(ana, { id: edu.id, school: "University of Lisbon", field: "Computer Science" });
    expect(await db.education.findUniqueOrThrow({ where: { id: edu.id } })).toMatchObject({ field: "Computer Science", degree: null });
    await expect(upsertEducation(bea, { id: edu.id, school: "Nope" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await deleteEducation(ana, edu.id);
    expect(await db.education.count()).toBe(0);

    // Caps on the number of entries.
    await db.experience.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ userId: ana.id, title: `Job ${i}`, company: "Co", startDate: new Date() })) });
    await expect(upsertExperience(ana, { title: "One more", company: "Co", startDate: new Date() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await db.education.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ userId: ana.id, school: `School ${i}` })) });
    await expect(upsertEducation(ana, { school: "One more" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("tracks profile completeness for the onboarding checklist", async () => {
    const ana = await createUser({ username: "ana", verified: false });
    const start = (await profileCompleteness(ana.id))!;
    expect(start.done).toBe(0);
    expect(start.total).toBe(6);
    await db.user.update({ where: { id: ana.id }, data: { emailVerifiedAt: new Date() } });
    await setSkills(ana, ["React"], { headline: "Dev", availability: ["OPEN_TO_VOLUNTEER"] });
    await db.profile.update({ where: { userId: ana.id }, data: { avatarArt: "bee-1" } });
    await createProject(ana, project("ana-p", "PUBLIC"));
    expect((await profileCompleteness(ana.id))!.done).toBe(6);
    expect(await profileCompleteness("missing")).toBeNull();
  });
});
