import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// Generates README screenshots against a seeded local instance.
// QD_E2E_USER, QD_E2E_PASSWORD (empty for a passwordless account),
// QD_E2E_CONNECTION, QD_E2E_SQL, and QD_E2E_SCREENSHOT_DIR must be set.
// QD_E2E_BROWSE_CONNECTION, QD_E2E_BROWSE_SCHEMA, and QD_E2E_BROWSE_TABLE
// add the data browser and table structure screenshots.
const username = process.env.QD_E2E_USER;
const password = process.env.QD_E2E_PASSWORD ?? "";
const passwordSet = process.env.QD_E2E_PASSWORD !== undefined;
const connection = process.env.QD_E2E_CONNECTION;
const query = process.env.QD_E2E_SQL;
const screenshotDir = process.env.QD_E2E_SCREENSHOT_DIR;
const browseConnection = process.env.QD_E2E_BROWSE_CONNECTION;
const browseSchema = process.env.QD_E2E_BROWSE_SCHEMA;
const browseTable = process.env.QD_E2E_BROWSE_TABLE;

test.skip(
  !username || !passwordSet || !connection || !query || !screenshotDir,
  "Set QD_E2E_USER, QD_E2E_PASSWORD, QD_E2E_CONNECTION, QD_E2E_SQL, and QD_E2E_SCREENSHOT_DIR.",
);

test("captures workspace screenshot", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await signIn(page);

  await page.keyboard.press("Control+K");
  await page.getByRole("combobox", { name: "Search commands" }).fill(`New tab in ${connection}`);
  await page.keyboard.press("Enter");

  await expandSchema(page);

  const editor = page.locator(".cm-content").first();
  await editor.click();
  await page.keyboard.type(query!);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("grid", { name: /Query results/ })).toBeVisible({
    timeout: 20_000,
  });

  await expandSchema(page);

  await page.waitForTimeout(600);
  await page.screenshot({
    path: path.join(screenshotDir!, "workspace.png"),
    fullPage: false,
  });
});

test("captures data browser and table structure screenshots", async ({ page }) => {
  test.skip(
    !browseConnection || !browseSchema || !browseTable,
    "Set QD_E2E_BROWSE_CONNECTION, QD_E2E_BROWSE_SCHEMA, and QD_E2E_BROWSE_TABLE.",
  );

  await page.setViewportSize({ width: 1440, height: 920 });
  await signIn(page);

  await page
    .getByRole("button", { name: new RegExp(escapeRegExp(browseConnection!)) })
    .first()
    .click();
  await expect(
    page.getByRole("group", { name: `${browseConnection} schema` }),
  ).toBeVisible();
  await page.getByRole("button", { name: browseSchema!, exact: true }).click();
  await page.getByRole("button", { name: browseTable!, exact: true }).click();

  const toolbar = page.getByRole("toolbar", {
    name: `Data browser for ${browseTable}`,
  });
  await expect(toolbar).toBeVisible();
  await expect(page.getByRole("grid", { name: /Query results/ })).toBeVisible({
    timeout: 20_000,
  });

  await page.waitForTimeout(500);
  await page.screenshot({
    path: path.join(screenshotDir!, "data-browser.png"),
    fullPage: false,
  });

  await page.getByRole("button", { name: "Structure", exact: true }).click();
  await expect(page.getByText("Table structure", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.waitForTimeout(300);
  await page.screenshot({
    path: path.join(screenshotDir!, "table-structure.png"),
    fullPage: false,
  });
});

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(username!);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "One deck for every datastore." }),
  ).toBeVisible();
}

async function expandSchema(page: Page) {
  if (!browseSchema || !browseTable) {
    return;
  }

  const expand = page.getByRole("button", { name: `Expand ${browseSchema}` });
  if ((await expand.count()) > 0) {
    await expand.click();
    await expect(page.getByText(browseTable, { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
