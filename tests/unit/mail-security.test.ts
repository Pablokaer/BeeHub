import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ sendMail: vi.fn(), error: vi.fn(), warn: vi.fn(), findSuppression: vi.fn() }));
vi.mock("@/server/db", () => ({ db: { emailSuppression: { findUnique: mocks.findSuppression } } }));
vi.mock("@/server/env", () => ({ env: () => ({ NODE_ENV: "production", SMTP_URL: "smtp://test.invalid", MAIL_FROM: "app@test.invalid" }) }));
vi.mock("@/server/logger", () => ({ logger: { error: mocks.error, warn: mocks.warn } }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: mocks.sendMail }) } }));
import { EmailDeliveryError, sendEmail } from "@/server/mail/mailer";
import { redactSecrets } from "@/server/security/redact";
beforeEach(() => { vi.resetAllMocks(); mocks.findSuppression.mockResolvedValue(null); mocks.sendMail.mockResolvedValue({}); });

it("delivers the recovery link and reports SENT only after the transport accepted it", async () => {
  const text = "https://app.test/reset?token=secret-recovery-token";
  await expect(sendEmail({ to: "member@test.invalid", kind: "password-reset", subject: "Reset", text })).resolves.toEqual({ status: "SENT" });
  expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({ text, to: "member@test.invalid" }));
});

it("throws a sanitized error on transport failure, so the job is retried", async () => {
  mocks.sendMail.mockRejectedValue(Object.assign(new Error("smtp://user:secret-password@test.invalid rejected <member@test.invalid> for https://app.test/reset?token=abc"), { code: "EENVELOPE", responseCode: 550 }));
  const err = await sendEmail({ to: "member@test.invalid", kind: "password-reset", subject: "Reset", text: "token" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(EmailDeliveryError);
  const message = (err as Error).message;
  expect(message).toContain("code EENVELOPE, reply 550");
  for (const secret of ["secret-password", "member@test.invalid", "token=abc", "app.test"]) expect(message).not.toContain(secret);
  expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain("member@test.invalid");
});

it("never sends to a suppressed address", async () => {
  mocks.findSuppression.mockResolvedValue({ id: "s" });
  await expect(sendEmail({ to: "gone@test.invalid", kind: "verify-email", subject: "Hi", text: "x" })).resolves.toEqual({ status: "SUPPRESSED" });
  expect(mocks.sendMail).not.toHaveBeenCalled();
});

it("redacts URLs, addresses and token parameters", () => {
  expect(redactSecrets("550 <a.b+c@mail.example.org>: see https://x.test/verify-email?token=AbC_123 or token=zzz")).toBe("550 <[address]>: see [url] or token=[redacted]");
});
