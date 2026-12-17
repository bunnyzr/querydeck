/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import {
  computeColumnWidths,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
} from "./grid-layout.ts";

test("reserves room for the column name, type, and sort affordance", () => {
  const columns = [
    { name: "id", type: "int8" },
    { name: "success", type: "bool" },
    { name: "latency_ms", type: "int4" },
    { name: "created_at", type: "timestamptz" },
  ];
  const [id, success, latency, created] = computeColumnWidths(columns, []);

  assert.equal(id, MIN_COLUMN_WIDTH);
  // 7 chars * 7.5 + 4 * 7 + 42 chrome = 122.5; the previous 112px width cut
  // "success" to "succ…" because the hidden sort icon still occupied space.
  assert.ok(success >= 122, `success width was ${success}`);
  assert.ok(latency >= 144, `latency_ms width was ${latency}`);
  assert.ok(created >= 192, `created_at width was ${created}`);
});

test("keeps full ISO timestamps visible without truncation", () => {
  const [width] = computeColumnWidths(
    [{ name: "created_at", type: "timestamptz" }],
    [["2026-12-01T00:02:00Z"]],
  );

  // 20 monospace characters at 7.85px plus 18px of cell padding.
  assert.ok(width >= 20 * 7.85 + 18, `timestamp column width was ${width}`);
});

test("clamps very long values and wide characters", () => {
  const widths = computeColumnWidths(
    [
      { name: "payload", type: "jsonb" },
      { name: "标题", type: "text" },
    ],
    [["x".repeat(200), "中文内容示例标题"]],
  );

  assert.equal(widths[0], MAX_COLUMN_WIDTH);
  assert.ok(widths[1] >= MIN_COLUMN_WIDTH);
  assert.ok(widths[1] > 112, `wide characters should widen the column: ${widths[1]}`);
});
