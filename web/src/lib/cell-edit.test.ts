/// <reference types="node" />

import assert from "node:assert/strict";
import test from "node:test";
import {
  cellEditNeedsModal,
  cellEditorSpec,
  cellFitsWidth,
  databaseValueFromDisplay,
  fromEditorInput,
  isUnchangedCellValue,
  isValidEditorInput,
  toEditorInput,
} from "./cell-edit.ts";

test("maps column types to editor kinds", () => {
  assert.deepEqual(cellEditorSpec("DATETIME", "mysql"), {
    kind: "datetime",
    tzAware: false,
    dialect: "mysql",
  });
  assert.deepEqual(cellEditorSpec("DATE", "mysql"), {
    kind: "date",
    tzAware: false,
    dialect: "mysql",
  });
  assert.deepEqual(cellEditorSpec("timestamp", "postgres"), {
    kind: "datetime",
    tzAware: false,
    dialect: "postgres",
  });
  assert.deepEqual(cellEditorSpec("timestamptz", "postgres"), {
    kind: "datetime",
    tzAware: true,
    dialect: "postgres",
  });
  assert.deepEqual(cellEditorSpec("time", "postgres"), {
    kind: "time",
    tzAware: false,
    dialect: "postgres",
  });
  assert.equal(cellEditorSpec("datetime(6)", "mysql").kind, "datetime");
  assert.equal(cellEditorSpec("time(6)", "mysql").kind, "time");
  assert.equal(cellEditorSpec("timetz", "postgres").kind, "text");
  assert.equal(cellEditorSpec("varchar", "mysql").kind, "text");
});

test("turns displayed timestamps into editor input", () => {
  const datetime = cellEditorSpec("timestamptz", "postgres");
  assert.equal(
    toEditorInput(datetime, "2024-01-02T03:04:05.123456Z"),
    "2024-01-02T03:04:05.123456",
  );
  assert.equal(toEditorInput(datetime, null), "");

  const date = cellEditorSpec("date", "mysql");
  assert.equal(toEditorInput(date, "2024-01-02T00:00:00Z"), "2024-01-02");

  const time = cellEditorSpec("time", "postgres");
  assert.equal(toEditorInput(time, "03:04:05.123456"), "03:04:05.123456");
});

test("writes editor input in the dialect's format", () => {
  assert.equal(
    fromEditorInput(cellEditorSpec("DATETIME", "mysql"), "2024-01-02T04:00:00", null),
    "2024-01-02 04:00:00",
  );
  assert.equal(
    fromEditorInput(
      cellEditorSpec("timestamptz", "postgres"),
      "2024-01-02T04:00:00",
      null,
    ),
    "2024-01-02T04:00:00Z",
  );
  assert.equal(
    fromEditorInput(cellEditorSpec("timestamp", "postgres"), "2024-01-02T04:00:00", null),
    "2024-01-02 04:00:00",
  );
});

test("keeps fractional seconds that the editor cannot display", () => {
  const mysql = cellEditorSpec("DATETIME", "mysql");
  assert.equal(
    fromEditorInput(mysql, "2024-01-02T03:04:05", "2024-01-02T03:04:05.123456Z"),
    "2024-01-02 03:04:05.123456",
  );
  assert.equal(
    fromEditorInput(mysql, "2024-01-02T04:00:00", "2024-01-02T03:04:05.123456Z"),
    "2024-01-02 04:00:00",
  );

  const tz = cellEditorSpec("timestamptz", "postgres");
  assert.equal(
    fromEditorInput(tz, "2024-01-02T03:04:05", "2024-01-02T03:04:05.123456Z"),
    "2024-01-02T03:04:05.123456Z",
  );
});

test("converts displayed values for editing", () => {
  assert.equal(databaseValueFromDisplay(cellEditorSpec("date", "postgres"), null), null);
  assert.equal(
    databaseValueFromDisplay(cellEditorSpec("date", "postgres"), "2024-01-02T00:00:00Z"),
    "2024-01-02",
  );
  assert.equal(
    databaseValueFromDisplay(cellEditorSpec("varchar", "mysql"), "plain"),
    "plain",
  );
});

test("accepts pasted SQL and ISO timestamps", () => {
  const mysql = cellEditorSpec("DATETIME", "mysql");
  assert.equal(
    fromEditorInput(mysql, "2026-12-12 10:35:22", null),
    "2026-12-12 10:35:22",
  );
  assert.equal(
    fromEditorInput(mysql, "2026-12-12T10:35:22Z", null),
    "2026-12-12 10:35:22",
  );
  assert.equal(
    fromEditorInput(mysql, "2026-12-12T10:35:22.123456Z", null),
    "2026-12-12 10:35:22.123456",
  );

  const tz = cellEditorSpec("timestamptz", "postgres");
  assert.equal(
    fromEditorInput(tz, "2026-12-12 10:35:22+08:00", null),
    "2026-12-12T02:35:22Z",
  );
  assert.equal(
    fromEditorInput(tz, "2026-12-12 10:35:22.123456+00", null),
    "2026-12-12T10:35:22.123456Z",
  );
});

test("validates temporal input", () => {
  const date = cellEditorSpec("date", "postgres");
  assert.equal(isValidEditorInput(date, "2024-02-29"), true);
  assert.equal(isValidEditorInput(date, "2024-02-30"), false);
  assert.equal(isValidEditorInput(date, "2024-2-1"), false);

  const datetime = cellEditorSpec("timestamptz", "postgres");
  assert.equal(isValidEditorInput(datetime, "2024-01-02T23:59:59"), true);
  assert.equal(isValidEditorInput(datetime, "2024-01-02 23:59:59"), true);
  assert.equal(isValidEditorInput(datetime, "2024-01-02T23:59:59Z"), true);
  assert.equal(isValidEditorInput(datetime, "2024-01-02 23:59:59+08:00"), true);
  assert.equal(isValidEditorInput(datetime, "2024-01-02T24:00:00"), false);
  assert.equal(isValidEditorInput(datetime, "2024-02-30 23:59:59"), false);
  assert.equal(isValidEditorInput(datetime, "2024-01-02T23:59:59+25:00"), false);

  const time = cellEditorSpec("time", "postgres");
  assert.equal(isValidEditorInput(time, "23:59:59.123"), true);
  assert.equal(isValidEditorInput(time, "23:59:59.123456"), true);
  assert.equal(isValidEditorInput(time, "23:60:00"), false);
});

test("formats structured values for the text editor", () => {
  const text = cellEditorSpec("jsonb", "postgres");
  assert.equal(
    toEditorInput(text, { region: "sh", attempt: 2 }),
    '{\n  "region": "sh",\n  "attempt": 2\n}',
  );
  assert.equal(
    databaseValueFromDisplay(text, { region: "sh" }),
    '{\n  "region": "sh"\n}',
  );
});

test("distinguishes an untouched NULL from an empty string edit", () => {
  const text = cellEditorSpec("text", "postgres");

  assert.equal(isUnchangedCellValue(text, null, "", false), true);
  assert.equal(isUnchangedCellValue(text, null, "", true), false);
  assert.equal(isUnchangedCellValue(text, null, null, true), true);
  assert.equal(isUnchangedCellValue(text, null, "value", true), false);
  assert.equal(isUnchangedCellValue(text, "", "", true), true);
  assert.equal(isUnchangedCellValue(text, "same", "same", true), true);
  assert.equal(isUnchangedCellValue(text, "old", "new", true), false);

  const date = cellEditorSpec("date", "postgres");
  assert.equal(isUnchangedCellValue(date, "2024-01-02T00:00:00Z", "2024-01-02", true), true);
  assert.equal(isUnchangedCellValue(date, "2024-01-02T00:00:00Z", null, true), false);
});

test("decides inline versus modal editing by rendered width", () => {
  assert.equal(cellFitsWidth("short", 160), true);
  assert.equal(cellFitsWidth("x".repeat(40), 160), false);
  assert.equal(cellFitsWidth("line one\nline two", 400), false);
});

test("opens structured and temporal values in the modal editor", () => {
  const text = cellEditorSpec("jsonb", "postgres");
  assert.equal(cellEditNeedsModal(text, "short", 460), false);
  assert.equal(cellEditNeedsModal(text, "x".repeat(40), 160), true);
  assert.equal(cellEditNeedsModal(text, { region: "sh" }, 460), true);
  assert.equal(cellEditNeedsModal(text, ["a", "b"], 460), true);
  assert.equal(cellEditNeedsModal(cellEditorSpec("date", "postgres"), "2024-01-02", 460), true);
  assert.equal(
    cellEditNeedsModal(cellEditorSpec("timestamptz", "postgres"), "2024-01-02", 460),
    true,
  );
});
