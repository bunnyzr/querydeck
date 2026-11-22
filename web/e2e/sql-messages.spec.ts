import { expect, test } from "@playwright/test";

const username = process.env.QD_E2E_USER;
const password = process.env.QD_E2E_PASSWORD ?? "";
const passwordSet = process.env.QD_E2E_PASSWORD !== undefined;
const connection = process.env.QD_E2E_MYSQL_CONNECTION;

test.skip(
  !username || !passwordSet || !connection,
  "Set QD_E2E_USER, QD_E2E_PASSWORD (empty for a passwordless account), and QD_E2E_MYSQL_CONNECTION to run the MySQL message test.",
);

test("shows MySQL notes and warnings with EXPLAIN output", async ({ page }) => {
  await page.goto("/");

  await page.getByLabel("Username", { exact: true }).fill(username!);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "One deck for every datastore." }),
  ).toBeVisible();

  await page.keyboard.press("Control+K");
  await page.getByRole("combobox", { name: "Search commands" }).fill(`New tab in ${connection}`);
  await page.keyboard.press("Enter");

  const editor = page.locator(".cm-content").first();
  await editor.click();
  await page.keyboard.type("SELECT 1 / 0 AS divided;\nEXPLAIN SELECT 1;");
  await page.getByRole("button", { name: "Run", exact: true }).click();

  const warnings = page.getByText(/Warnings \(1\)/);
  await expect(warnings).toBeVisible({ timeout: 20_000 });
  await warnings.click();
  await expect(page.getByText(/Division by 0/)).toBeVisible();

  const resultTabs = page.getByRole("tablist", { name: "Result sets" });
  await expect(resultTabs.getByRole("tab", { name: "SELECT" })).toBeVisible();
  await resultTabs.getByRole("tab", { name: "EXPLAIN" }).click();

  await expect(page.getByText("Server notes (1)", { exact: true })).toBeVisible();
  await expect(page.getByText("Warnings (1)", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("grid", { name: /Query results/ })).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    page.getByRole("button", { name: "Sort by select_type", exact: true }),
  ).toBeVisible();
});
