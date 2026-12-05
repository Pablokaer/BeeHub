import { describe, expect, it } from "vitest";
import { compactNumber, formatDate, formatMonth, initials, plural, timeAgo, toDateInput } from "@/lib/format";
import { bool, enumList, list, page, str } from "@/lib/search-params";
import { isPixelPortraitKey, mediaUrl } from "@/lib/media";

describe("format", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

  it("describes how long ago something happened", () => {
    expect(timeAgo(ago(10), now)).toBe("just now");
    expect(timeAgo(ago(5 * 60), now)).toBe("5 minutes ago");
    expect(timeAgo(ago(3 * 3600), now)).toBe("3 hours ago");
    expect(timeAgo(ago(86400), now)).toBe("yesterday");
    expect(timeAgo(ago(3 * 86400).toISOString(), now)).toBe("3 days ago");
    // Older than a week: the date itself.
    expect(timeAgo(new Date("2026-05-01T12:00:00Z"), now)).toBe("May 1, 2026");
  });

  it("formats dates and months, empty for missing values", () => {
    expect(formatDate(new Date("2026-03-09T12:00:00Z"))).toBe("Mar 9, 2026");
    expect(formatDate("2026-03-09T12:00:00Z")).toBe("Mar 9, 2026");
    expect(formatDate(null)).toBe("");
    expect(formatMonth(new Date("2026-03-09T12:00:00Z"))).toBe("Mar 2026");
    expect(formatMonth("2026-03-09T12:00:00Z")).toBe("Mar 2026");
    expect(formatMonth(undefined)).toBe("");
    expect(toDateInput(new Date("2026-03-09T12:00:00Z"))).toBe("2026-03-09");
    expect(toDateInput("2026-03-09T12:00:00Z")).toBe("2026-03-09");
    expect(toDateInput(null)).toBe("");
  });

  it("builds initials, plurals and compact numbers", () => {
    expect(initials("  ")).toBe("?");
    expect(initials("madonna")).toBe("MA");
    expect(initials("Ana Maria Souza")).toBe("AS");
    expect(plural(1, "member")).toBe("1 member");
    expect(plural(1200, "member")).toBe("1,200 members");
    expect(plural(2, "person", "people")).toBe("2 people");
    expect(compactNumber(950)).toBe("950");
    expect(compactNumber(1540)).toBe("1.5K");
  });
});

describe("search params", () => {
  it("reads trimmed strings and the first of repeated values", () => {
    expect(str({ q: "  hello " }, "q")).toBe("hello");
    expect(str({ q: ["a", "b"] }, "q")).toBe("a");
    expect(str({ q: "   " }, "q")).toBeUndefined();
    expect(str({}, "q")).toBeUndefined();
    expect(str({ q: "x".repeat(300) }, "q")).toHaveLength(200);
  });

  it("splits lists, keeps enum members only and caps the length", () => {
    expect(list({ t: "a, b,,c" }, "t")).toEqual(["a", "b", "c"]);
    expect(list({ t: ["a,b", "c"] }, "t")).toEqual(["a", "b", "c"]);
    expect(list({}, "t")).toEqual([]);
    expect(list({ t: Array.from({ length: 30 }, (_, i) => `v${i}`).join(",") }, "t")).toHaveLength(20);
    expect(enumList({ s: "IDEA,NOPE,MVP" }, "s", { IDEA: "Idea", MVP: "MVP" })).toEqual(["IDEA", "MVP"]);
  });

  it("parses the page number and booleans", () => {
    expect(page({ page: "3" })).toBe(3);
    expect(page({ page: "2.7" })).toBe(2);
    expect(page({ page: "-1" })).toBe(1);
    expect(page({ page: "abc" })).toBe(1);
    expect(page({})).toBe(1);
    for (const v of ["1", "true", "yes"]) expect(bool({ b: v }, "b")).toBe(true);
    for (const v of ["0", "false", "no"]) expect(bool({ b: v }, "b")).toBe(false);
    expect(bool({ b: "maybe" }, "b")).toBeUndefined();
  });
});

describe("media", () => {
  it("builds media URLs and recognises legacy pixel portraits", () => {
    expect(mediaUrl("2026/a.webp")).toBe("/api/media/2026/a.webp");
    expect(mediaUrl(null)).toBeNull();
    expect(isPixelPortraitKey("2026/a.px.webp")).toBe(true);
    expect(isPixelPortraitKey("2026/a.webp")).toBe(false);
    expect(isPixelPortraitKey(undefined)).toBe(false);
  });
});
