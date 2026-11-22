import { expect, test } from "@playwright/test";

const username = process.env.QD_E2E_USER;
const password = process.env.QD_E2E_PASSWORD ?? "";
const passwordSet = process.env.QD_E2E_PASSWORD !== undefined;
const connection = process.env.QD_E2E_CONNECTION;
const query = process.env.QD_E2E_SQL;

test.skip(
  !username || !passwordSet,
  "Set QD_E2E_USER and QD_E2E_PASSWORD (empty for a passwordless account) to run UI tests against a running instance.",
);

test("signs in, navigates, and runs a query", async ({ page }) => {
  await page.goto("/");

  await page.getByLabel("Username", { exact: true }).fill(username!);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(
    page.getByRole("heading", { name: "One deck for every datastore." }),
  ).toBeVisible();

  // Command palette opens and closes with the keyboard.
  await page.keyboard.press("Control+K");
  await expect(page.getByRole("combobox", { name: "Search commands" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Search commands" })).toHaveCount(0);

  // Admin area renders for administrators.
  const adminLink = page.getByRole("link", { name: "Administration" });
  if ((await adminLink.count()) > 0) {
    await adminLink.click();
    await expect(page.getByRole("heading", { name: "Users" })).toBeVisible();
    await page.getByRole("link", { name: "Workspace", exact: true }).click();
  }

  if (connection && query) {
    await page.keyboard.press("Control+K");
    await page.getByRole("combobox", { name: "Search commands" }).fill(`New tab in ${connection}`);
    await page.keyboard.press("Enter");

    const editor = page.locator(".cm-content").first();
    await editor.click();
    await page.keyboard.type(query);

    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByRole("grid", { name: /Query results/ })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Query error")).toHaveCount(0);
  }
});
