import { expect, test } from "@playwright/test";
import { account, expectToast, hydrated, newUserPage, query, signUpAndVerify, L } from "./helpers";

// Keyboard and screen-reader users must not be thrown back to the top of the page when a
// form fails or an in-place action updates it (A11Y-02).

test("an invalid submit moves focus to the first invalid field", async ({ page }) => {
  await query(`DELETE FROM "RateLimit" WHERE key LIKE 'signup:%'`);
  await page.goto("/signup");
  await L(page, "Name", { exact: true }).fill("Kay Keys");
  await L(page, "Email").fill("not-an-email");
  await L(page, "Password").fill("e2e password long enough");
  await hydrated(page.getByRole("button", { name: "Create account" }));
  // Enter in the last field submits the form, as a keyboard user would.
  await L(page, "Password").press("Enter");

  const email = L(page, "Email");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toBeFocused();
  await expect(page).toHaveURL(/\/signup/);
});

test("signup without the age attestation is refused and focuses the checkbox", async ({ page }) => {
  await query(`DELETE FROM "RateLimit" WHERE key LIKE 'signup:%'`);
  await page.goto("/signup");
  await L(page, "Name", { exact: true }).fill("Young Person");
  await L(page, "Email").fill(`young-${Date.now()}@e2e.test`);
  await L(page, "Password").fill("e2e password long enough");
  const submit = page.getByRole("button", { name: "Create account" });
  await hydrated(submit);
  await submit.click();

  const age = page.getByRole("checkbox", { name: /^I am at least \d+ years old$/ });
  await expect(age).toHaveAttribute("aria-invalid", "true");
  await expect(age).toBeFocused();
  await expect(page.getByText(/Confirm that you are at least \d+ years old/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeHidden();
});

test("Connect, Like and Reply keep keyboard focus on the control or its replacement", async ({ page, browser }) => {
  const a = account("kbd", "Kim Keyboard");
  await signUpAndVerify(page, a);
  const bPage = await newUserPage(browser);
  const b = account("kbt", "Kai Target");
  await signUpAndVerify(bPage, b);

  // Connect is replaced by "Request sent"; focus follows to the new button.
  await page.goto(`/u/${b.username}`);
  const connect = page.getByRole("button", { name: `Connect with ${b.name}` });
  await hydrated(connect);
  await connect.press("Enter");
  await expectToast(page, "Connection request sent.");
  await expect(page.getByRole("button", { name: "Request sent" })).toBeFocused();

  // Like stays on the same button, which now reads "Unlike".
  const body = `Testing keyboard focus ${Date.now()}`;
  await page.goto("/feed");
  await L(page, "Post text").click();
  await L(page, "Post text").fill(body);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expectToast(page, "Posted.");
  await page.goto("/feed?mode=latest");
  const post = page.getByRole("article", { name: `Post by ${a.name}` }).first();
  const like = post.getByRole("button", { name: /\bLike/ });
  await hydrated(like);
  await like.press("Enter");
  await expect(post.getByRole("button", { name: /Unlike/ })).toBeFocused();
  await expect(post.getByRole("button", { name: /Unlike/ })).toHaveAttribute("aria-pressed", "true");

  // On the post page, a comment is announced, and closing a reply returns focus to "Reply".
  const [row] = await query<{ id: string }>(`SELECT id FROM "Post" WHERE body = $1`, [body]);
  await page.goto(`/posts/${row!.id}`);
  // The post page names its author in the title and in its visually hidden h1 (A11Y-10).
  await expect(page).toHaveTitle(`Post by ${a.name} · BeeHub`);
  await expect(page.getByRole("heading", { level: 1, name: `Post by ${a.name}` })).toHaveCount(1);
  await L(page, "Comment", { exact: true }).fill("A first comment");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expectToast(page, "Comment posted.");

  const reply = page.getByRole("button", { name: "Reply", exact: true }).first();
  await hydrated(reply);
  await reply.press("Enter");
  await expect(L(page, "Reply", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(reply).toBeFocused();

  await reply.press("Enter");
  const replyField = L(page, "Reply", { exact: true });
  await replyField.fill("A keyboard reply");
  await page.locator("form").filter({ has: replyField }).getByRole("button", { name: "Reply", exact: true }).press("Enter");
  await expectToast(page, "Reply posted.");
  await expect(reply).toBeFocused();
});
