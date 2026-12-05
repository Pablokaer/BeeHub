import { expect, test } from "@playwright/test";
import { account, newUserPage, signUpAndVerify, L, T } from "./helpers";

test("two people exchange direct messages without reloading", async ({ page, browser }) => {
  const ana = account("rt-ana", "Ana Realtime");
  await signUpAndVerify(page, ana);
  const bo = account("rt-bo", "Bo Realtime");
  const b = await newUserPage(browser);
  await signUpAndVerify(b, bo);

  // Ana opens a conversation from Bo's profile (members accept messages from everyone by default).
  await page.goto(`/u/${bo.username}`);
  await page.getByRole("button", { name: "Message" }).filter({ visible: true }).click();
  await page.waitForURL(/\/messages\/[a-z0-9]+$/);
  const thread = new URL(page.url()).pathname;
  await L(page, "Message", { exact: true }).fill("Hi Bo, are you around?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(T(page, "Hi Bo, are you around?")).toBeVisible();

  // Bo has the thread open and stays on it; nothing below reloads either page.
  const streamed = b.waitForResponse((r) => r.url().includes("/stream") && r.status() === 200);
  await b.goto(thread);
  await expect(T(b, "Hi Bo, are you around?")).toBeVisible();
  await streamed;

  await L(b, "Message", { exact: true }).fill("Yes! Pushed to you live.");
  await b.getByRole("button", { name: "Send" }).click();
  // Well under the old 4 s polling interval: this arrives over the stream.
  await expect(T(page, "Yes! Pushed to you live.")).toBeVisible({ timeout: 3_000 });

  // The box clears once each send succeeds; filling before that would be wiped by the reset.
  const box = L(page, "Message", { exact: true });
  for (const text of ["One", "Two", "Three"]) {
    await box.fill(`Burst ${text}`);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(box).toHaveValue("");
  }
  for (const text of ["One", "Two", "Three"]) await expect(T(b, `Burst ${text}`)).toBeVisible({ timeout: 3_000 });
});
