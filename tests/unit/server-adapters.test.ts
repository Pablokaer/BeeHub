import { describe, expect, it, vi } from "vitest";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError } from "@/server/errors";

const cookieSet = vi.fn();
vi.mock("next/headers", () => ({ cookies: async () => ({ set: cookieSet }) }));
vi.mock("@/server/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const { handleApi } = await import("@/server/http");
// assertSameOrigin (APP_URL / ALLOWED_ORIGINS, SEC-15) is covered in same-origin.test.ts.
const { FLASH_COOKIE, parse, parseForm, runAction, setFlash } = await import("@/server/action-utils");
const { orNotFound } = await import("@/server/page-utils");

/** Next.js marks its control-flow errors (notFound, redirect) with a digest. */
const isNextSignal = (e: unknown) => typeof e === "object" && e !== null && "digest" in e;

describe("handleApi", () => {
  it("passes responses through and maps errors to the JSON envelope", async () => {
    const ok = await handleApi(async () => Response.json({ hi: 1 }));
    expect(await ok.json()).toEqual({ hi: 1 });

    const conflict = await handleApi(async () => { throw new ConflictError("Taken"); });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: { code: "CONFLICT", message: "Taken" } });

    const crash = await handleApi(async () => { throw new Error("boom"); });
    expect(crash.status).toBe(500);
    expect((await crash.json()).error.code).toBe("INTERNAL");
  });

  it("re-throws Next.js control flow", async () => {
    await expect(handleApi(async () => notFound())).rejects.toSatisfy(isNextSignal);
  });
});

describe("action helpers", () => {
  const schema = z.object({ name: z.string().min(2, "Too short"), tags: z.array(z.string()).default([]) });

  it("parses input or throws field errors", () => {
    expect(parse(schema, { name: "Ana" })).toEqual({ name: "Ana", tags: [] });
    expect(() => parse(schema, { name: "A" })).toThrow(expect.objectContaining({ code: "VALIDATION", fieldErrors: { name: "Too short" } }));
    const fd = new FormData();
    fd.set("name", "Bea");
    fd.append("tags", "a");
    fd.append("tags", "b");
    expect(parseForm(schema, fd, ["tags"])).toEqual({ name: "Bea", tags: ["a", "b"] });
  });

  it("turns action outcomes into ActionState", async () => {
    expect(await runAction(async () => undefined)).toMatchObject({ ok: true, at: expect.any(Number) });
    expect(await runAction(async () => ({ ok: true, data: 7 }))).toMatchObject({ ok: true, data: 7 });
    expect(await runAction(async () => { throw new NotFoundError("Gone"); })).toMatchObject({ ok: false, message: "Gone" });
    expect(await runAction(async () => { throw new Error("boom"); })).toMatchObject({ ok: false, message: expect.stringContaining("Something went wrong") });
    await expect(runAction(async () => notFound())).rejects.toSatisfy(isNextSignal);
  });

  it("sets a short-lived flash cookie", async () => {
    await setFlash("Saved");
    expect(cookieSet).toHaveBeenCalledWith(FLASH_COOKIE, JSON.stringify({ message: "Saved", kind: "success" }), expect.objectContaining({ maxAge: 30, httpOnly: false }));
  });
});

describe("orNotFound", () => {
  it("renders the 404 page for missing or forbidden resources and re-throws anything else", async () => {
    expect(await orNotFound(Promise.resolve(5))).toBe(5);
    await expect(orNotFound(Promise.reject(new NotFoundError()))).rejects.toSatisfy(isNextSignal);
    await expect(orNotFound(Promise.reject(new ForbiddenError()))).rejects.toSatisfy(isNextSignal);
    await expect(orNotFound(Promise.reject(new ConflictError("x")))).rejects.toBeInstanceOf(ConflictError);
  });
});
