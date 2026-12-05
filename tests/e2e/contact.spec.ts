import { expect, test } from "@playwright/test";
import { hydrated, L, query, uid } from "./helpers";

// LAUNCH-10: a public way to reach the team, linked from the footer and the auth pages, with a form
// anyone can use without an account.
test("a visitor finds the contact page from the footer and sends a takedown request", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Contact" }).click();
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByRole("heading", { level: 1, name: "Contact us" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Abuse reports and content removal requests" })).toBeVisible();
  await expect(page.getByRole("link", { name: /@/ }).first()).toHaveAttribute("href", /^mailto:/);

  const email = `visitor-${uid()}@e2e.test`;
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Send message" }) });
  await hydrated(form.getByRole("button", { name: "Send message" }));
  await L(page, "What is it about?").selectOption("TAKEDOWN");
  await L(page, "Your name").fill("Visitor Example");
  await L(page, "Your email").fill(email);
  await L(page, "Subject").fill("Please remove this post");
  await L(page, "Message", { exact: true }).fill("This post shows my photo without my consent. Please take it down.");
  // A takedown notice must name the content.
  await form.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Give the link to the content you want removed")).toBeVisible();
  await L(page, /Link to the content concerned/).fill("https://example.org/posts/123");
  await form.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/we received your message \(reference [A-Z0-9]{8}\)/).first()).toBeVisible();

  const rows = await query<{ category: string }>(`SELECT category FROM "SupportRequest" WHERE email = $1`, [email]);
  expect(rows).toEqual([{ category: "TAKEDOWN" }]);
});

test("the sign-in pages link to the contact page", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "Need help? Contact us" })).toHaveAttribute("href", "/contact");
});
