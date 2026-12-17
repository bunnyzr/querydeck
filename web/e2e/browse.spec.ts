import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const username = process.env.QD_E2E_USER;
const password = process.env.QD_E2E_PASSWORD ?? "";
const passwordSet = process.env.QD_E2E_PASSWORD !== undefined;
const connectionName = process.env.QD_E2E_BROWSE_CONNECTION;
const schemaName = process.env.QD_E2E_BROWSE_SCHEMA;
const tableName = process.env.QD_E2E_BROWSE_TABLE;
// The fixture table's matching rows; override for another seeded table.
const filterRows = process.env.QD_E2E_BROWSE_FILTER_ROWS ?? "49";

test.skip(
  !username || !passwordSet || !connectionName || !schemaName || !tableName,
  "Set QD_E2E_USER, QD_E2E_PASSWORD (empty for a passwordless account), QD_E2E_BROWSE_CONNECTION, QD_E2E_BROWSE_SCHEMA, and QD_E2E_BROWSE_TABLE to run the data browser test.",
);

test("opens a table in the data browser, pages through rows, and opens a separate SQL tab", async ({
  page,
}) => {
  const toolbar = await openTable(page);

  await expect(toolbar.getByText(/Rows 1.100/)).toBeVisible();
  await expect(page.getByRole("grid", { name: /Query results: 100 rows/ })).toBeVisible();

  await page.getByRole("button", { name: "Next page" }).click();
  await expect(toolbar.getByText(/Rows 101.200/)).toBeVisible({ timeout: 20_000 });

  const pageInput = page.getByRole("textbox", { name: "Page number" });
  await expect(pageInput).toHaveValue("2");
  await pageInput.fill("1");
  await pageInput.press("Enter");
  await expect(toolbar.getByText(/Rows 1.100/)).toBeVisible({ timeout: 20_000 });
  await expect(pageInput).toHaveValue("1");
  await pageInput.fill("2");
  await pageInput.press("Enter");
  await expect(toolbar.getByText(/Rows 101.200/)).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "Open SQL" }).click();
  await expect(toolbar).toHaveCount(0);
  await expect(page.locator(".cm-content").first()).toContainText("LIMIT 100 OFFSET 100;");

  const dataTab = page.getByRole("tab", {
    name: new RegExp(`${escapeRegExp(tableName)}$`),
  });
  const queryTab = page.getByRole("tab", {
    name: new RegExp(`${escapeRegExp(tableName)} · SQL`),
  });
  await expect(queryTab).toHaveAttribute("aria-selected", "true");
  await expect(dataTab).toBeVisible();

  // The data tab keeps its page and filters when the SQL tab is active.
  await dataTab.click();
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByText(/Rows 101.200/)).toBeVisible({ timeout: 20_000 });

  // Opening SQL again reuses the existing query tab.
  await page.getByRole("button", { name: "Open SQL" }).click();
  await expect(queryTab).toHaveCount(1);
  await expect(queryTab).toHaveAttribute("aria-selected", "true");
  await expect(toolbar).toHaveCount(0);
});

test("separates data and query tabs and reuses an existing query tab", async ({
  page,
}) => {
  await openTable(page);

  const openQuery = page.getByRole("button", {
    name: `Open ${tableName} in the query editor`,
  });
  await openQuery.click();
  const queryTab = page.getByRole("tab", {
    name: new RegExp(`${escapeRegExp(tableName)} · SQL`),
  });
  await expect(queryTab).toBeVisible();
  await expect(queryTab).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tab", { name: new RegExp(`${escapeRegExp(tableName)}$`) }),
  ).toBeVisible();

  await openQuery.click();
  await expect(queryTab).toHaveCount(1);

  await page
    .getByRole("tab", { name: new RegExp(`${escapeRegExp(tableName)}$`) })
    .click();
  await page.getByRole("button", { name: "Open SQL" }).click();
  await expect(queryTab).toHaveCount(1);
  await expect(queryTab).toHaveAttribute("aria-selected", "true");
});

test("searches and sorts table data on the server", async ({ page }) => {
  const toolbar = await openTable(page);
  const search = page.getByRole("searchbox", { name: "Search data" });
  await expect(search).toBeEnabled();

  await page.getByRole("button", { name: "Sort by id", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Sort by id, currently ascending" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Clear sort by id" }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Sort by id, currently ascending" })
    .click();
  await expect(
    page.getByRole("button", { name: "Sort by id, currently descending" }),
  ).toBeVisible();

  await search.fill("zzz-no-such-value");
  await search.press("Enter");
  await expect(toolbar.getByText("No rows", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole("grid")).toContainText("No rows returned.");

  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(toolbar.getByText(/Rows 1.100/)).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "Clear sort by id" }).click();
  await expect(
    page.getByRole("button", { name: "Sort by id", exact: true }),
  ).toBeVisible();

  const grid = page.getByRole("grid").first();
  const label = (await grid.getAttribute("aria-label")) ?? "";
  const totalColumns = Number(/(\d+) columns?/.exec(label)?.[1]);
  expect(totalColumns).toBeGreaterThan(1);

  await page.getByRole("button", { name: "Choose columns" }).click();
  await page.getByRole("menuitemcheckbox", { name: "payload" }).click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("grid", { name: new RegExp(`${totalColumns - 1} columns`) }),
  ).toBeVisible();
  await expect(
    page.getByText(`${totalColumns - 1} of ${totalColumns} cols`),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Sort by payload" }),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Choose columns" }).click();
  await page.getByRole("menuitem", { name: "Show all columns" }).click();
  await expect(
    page.getByRole("grid", { name: new RegExp(`${totalColumns} columns`) }),
  ).toBeVisible();
});

test("selects rows and downloads only the selected data", async ({ page }) => {
  await openTable(page);

  await page.getByRole("checkbox", { name: "Select row 1", exact: true }).check();
  await page.getByRole("checkbox", { name: "Select row 2", exact: true }).check();
  await expect(page.getByText("2 selected", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Copy or download results" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Download selected CSV" }),
  ).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download selected CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.csv$/);

  const path = await download.path();
  if (!path) {
    throw new Error("selected CSV download did not produce a local file");
  }
  const csv = await readFile(path, "utf8");
  expect(csv.trim().split(/\r?\n/)).toHaveLength(3);

  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("2 selected", { exact: true })).toHaveCount(0);
});

test("pins table structure while writing a query", async ({ page }) => {
  await openTable(page);

  await page
    .getByRole("button", { name: `Inspect ${tableName} in side panel` })
    .click();
  const inspector = page.getByRole("complementary", {
    name: `Structure for ${tableName}`,
  });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("tab", { name: /^Fields/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(inspector.getByText("payload", { exact: true })).toBeVisible();

  await page.keyboard.press("Alt+T");
  await expect(inspector).toBeVisible();
  await expect(
    page.locator('select[aria-label="Schema"], select[aria-label="Database"]'),
  ).toBeVisible();

  await page.getByRole("button", { name: "Close structure inspector" }).click();
  await expect(inspector).toHaveCount(0);
});

test("formats SQL in the editor", async ({ page }) => {
  await openTable(page);
  await page.keyboard.press("Alt+T");

  const editor = page.locator(".cm-content").first();
  await editor.click();
  await page.keyboard.type("select id,event from events where id=1;");
  await page.getByRole("button", { name: "Format", exact: true }).click();

  await expect(editor.locator(".cm-line").nth(0)).toHaveText("SELECT id, event");
  await expect(editor.locator(".cm-line").nth(1)).toHaveText("FROM events");
  await expect(editor.locator(".cm-line").nth(2)).toHaveText("WHERE id = 1;");
});

test("shows table structure and applies graphical filters", async ({ page }) => {
  const toolbar = await openTable(page);

  await page.getByRole("button", { name: "Structure", exact: true }).click();
  await expect(page.getByText("Table structure", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Table info", { exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "payload", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "jsonb", exact: true })).toBeVisible();
  await expect(page.getByText("Indexes", { exact: true })).toBeVisible();
  await expect(page.getByText("Relations", { exact: true })).toBeVisible();
  await expect(page.getByText("Triggers", { exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Seq", exact: true })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Cardinality", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Data", exact: true }).click();
  await expect(page.getByText("Filters", { exact: true })).toBeVisible();
  await page.getByLabel("Filter 1 column").selectOption({ label: "event" });
  await page.getByLabel("Filter 1 operator").selectOption({ label: "LIKE" });
  await page.getByLabel("Filter 1 value").fill("%query.failed%");
  await page.getByRole("button", { name: "Apply", exact: true }).click();

  await expect(
    toolbar.getByText(new RegExp(`Rows 1.${filterRows}`)),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTitle(/LIKE '%query\.failed%'/)).toBeVisible();

  await page.getByRole("button", { name: "Disable all" }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(toolbar.getByText(/Rows 1.100/)).toBeVisible({ timeout: 20_000 });
});

test("previews the generated SQL and applies a custom clause", async ({ page }) => {
  const toolbar = await openTable(page);

  await page.getByRole("button", { name: "SQL", exact: true }).click();
  const panel = page.getByRole("region", { name: "Browse query" });
  await expect(panel).toBeVisible();
  await expect(panel.getByLabel("Generated SQL")).toContainText(tableName!);

  await page
    .locator("textarea#browse-clause")
    .fill("WHERE id = 1");
  await panel.getByRole("button", { name: "Apply", exact: true }).click();

  await expect(page.getByText("Custom clause", { exact: true })).toBeVisible();
  await expect(toolbar.getByText(/Rows 1\D1$/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel).toHaveCount(0);

  await page.getByRole("button", { name: "Clear clause", exact: true }).click();
  await expect(page.getByText("Custom clause", { exact: true })).toHaveCount(0);
  await expect(toolbar.getByText(/Rows 1.100/)).toBeVisible({ timeout: 20_000 });
});

test("keeps ordinary column headers readable", async ({ page }) => {
  await openTable(page);

  const clipped = await page.getByRole("columnheader").evaluateAll((headers) =>
    headers.flatMap((header) => {
      const label = header.querySelector("button span") ?? header.querySelector("span");
      const text = label?.textContent?.trim() ?? "";
      if (!label || text.length > 40) {
        return [];
      }
      return label.scrollWidth > label.clientWidth + 1 ? [text] : [];
    }),
  );

  expect(clipped).toEqual([]);
});

test("edits a structured cell in a dialog and discards the draft", async ({ page }) => {
  await openTable(page);

  const headers = await page.getByRole("columnheader").allTextContents();
  const payloadIndex = headers.findIndex((header) => header.startsWith("payload")) - 1;
  expect(payloadIndex).toBeGreaterThanOrEqual(0);

  const firstRow = page.getByRole("row").filter({
    has: page.getByRole("checkbox", { name: "Select row 1", exact: true }),
  });
  const payloadCell = firstRow.getByRole("gridcell").nth(payloadIndex);
  await payloadCell.dblclick();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Edit payload" })).toBeVisible();
  const editor = dialog.locator("textarea#cell-edit-input");
  await expect(editor).toBeVisible();
  await editor.fill('{"edited":true}');
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  await payloadCell.dblclick();
  await expect(
    page.getByRole("dialog").locator("textarea#cell-edit-input"),
  ).toHaveValue(/\{/);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
});

async function openTable(page: Page) {
  await page.goto("/");

  await page.getByLabel("Username", { exact: true }).fill(username!);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(
    page.getByRole("heading", { name: "One deck for every datastore." }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  await page
    .getByRole("button", { name: new RegExp(escapeRegExp(connectionName!)) })
    .first()
    .click();

  await expect(
    page.getByRole("group", { name: `${connectionName} schema` }),
  ).toBeVisible();

  await page.getByRole("button", { name: schemaName, exact: true }).click();
  await page.getByRole("button", { name: tableName, exact: true }).click();

  const toolbar = page.getByRole("toolbar", {
    name: `Data browser for ${tableName}`,
  });
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByText(/Rows 1.100/)).toBeVisible({ timeout: 20_000 });
  return toolbar;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
