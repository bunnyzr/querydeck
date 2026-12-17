import { displayWidth } from "./text.ts";

export type CellEditorKind = "text" | "date" | "datetime" | "time";

export interface CellEditorSpec {
  kind: CellEditorKind;
  // PostgreSQL timestamptz values are displayed in UTC; the editor keeps that
  // wall time and sends it back with a Z suffix.
  tzAware: boolean;
  dialect: "mysql" | "postgres";
}

const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?/;
const TIME_VALUE = /^(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?$/;
const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?$/;
// Accept both SQL's space separator and ISO 8601's T, with an optional
// trailing zone. Copying a value from another client should just work.
const DATETIME_FLEX =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(?:\s*(Z|([+-])(\d{2})(?::?(\d{2}))?))?$/i;
const TIME_INPUT = /^(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?$/;

export function cellEditorSpec(
  columnType: string | undefined,
  dialect: "mysql" | "postgres",
): CellEditorSpec {
  const type = (columnType ?? "").trim().toLowerCase();

  if (type === "date") {
    return { kind: "date", tzAware: false, dialect };
  }

  if (type.startsWith("timestamp")) {
    const tzAware =
      dialect === "postgres" &&
      (type.includes("tz") || type.includes("with time zone") || type.includes("with timezone"));
    return { kind: "datetime", tzAware, dialect };
  }

  if (type === "datetime" || type.startsWith("datetime(")) {
    return { kind: "datetime", tzAware: false, dialect };
  }

  if (type === "time" || type.startsWith("time(") || type === "time without time zone") {
    return { kind: "time", tzAware: false, dialect };
  }

  // timetz and any unrecognized type fall back to plain text so the stored
  // representation round-trips exactly.
  return { kind: "text", tzAware: false, dialect };
}

export function cellEditorText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

export function toEditorInput(spec: CellEditorSpec, display: unknown): string {
  if (display === null || display === undefined) {
    return "";
  }

  if (spec.kind === "text") {
    // Structured values are edited as documents, so keep the JSON readable
    // instead of forcing the user to edit a single compact line.
    return typeof display === "object"
      ? (JSON.stringify(display, null, 2) ?? cellEditorText(display))
      : cellEditorText(display);
  }

  const text = cellEditorText(display);
  switch (spec.kind) {
    case "date": {
      const match = DATE_PREFIX.exec(text);
      return match ? match[1] : "";
    }
    case "datetime": {
      const match = DATE_TIME.exec(text);
      if (!match) {
        return "";
      }
      const [, date, hours, minutes, seconds, fraction] = match;
      const time = `${hours}:${minutes}:${seconds ?? "00"}`;
      return `${date}T${time}${fraction ? `.${fraction.slice(0, 6)}` : ""}`;
    }
    case "time": {
      const match = TIME_VALUE.exec(text);
      if (!match) {
        return "";
      }
      const [, hours, minutes, seconds, fraction] = match;
      return `${hours}:${minutes}${seconds ? `:${seconds}` : ""}${
        fraction ? `.${fraction.slice(0, 6)}` : ""
      }`;
    }
    default:
      return text;
  }
}

// Converts the value in the editor back to the text the database should
// receive. Fractional seconds that the editor could not show are kept when the
// visible time is unchanged, so opening and saving a value never drops
// precision.
export function fromEditorInput(
  spec: CellEditorSpec,
  input: string,
  originalDisplay: unknown,
): string {
  if (spec.kind === "text") {
    return input;
  }

  if (spec.kind === "date") {
    return normalizeDate(input) ?? input;
  }

  if (spec.kind === "datetime") {
    const normalized = normalizeDatetime(spec, input);
    if (!normalized) {
      return input;
    }
    const match = DATETIME_INPUT.exec(normalized);
    if (!match) {
      return input;
    }

    const [, year, month, day, hours, minutes, seconds, fraction] = match;
    const date = `${year}-${month}-${day}`;
    const original = DATE_TIME.exec(cellEditorText(originalDisplay));
    let preciseFraction = fraction ?? "";

    if (
      !preciseFraction &&
      original &&
      original[1] === date &&
      original[2] === hours &&
      original[3] === minutes &&
      (original[4] ?? "00") === (seconds ?? "00")
    ) {
      preciseFraction = (original[5] ?? "").slice(0, 6);
    }

    const time = `${hours}:${minutes}:${seconds ?? "00"}`;
    const suffix = preciseFraction ? `.${preciseFraction}` : "";

    if (spec.dialect === "postgres" && spec.tzAware) {
      return `${date}T${time}${suffix}Z`;
    }

    return `${date} ${time}${suffix}`;
  }

  const normalized = normalizeTime(input);
  if (!normalized) {
    return input;
  }
  const match = TIME_INPUT.exec(normalized);
  if (!match) {
    return input;
  }

  const [, hours, minutes, seconds, fraction] = match;
  const original = TIME_VALUE.exec(cellEditorText(originalDisplay));
  let preciseFraction = fraction ?? "";

  if (
    !preciseFraction &&
    original &&
    original[1] === hours &&
    original[2] === minutes &&
    (original[3] ?? "00") === (seconds ?? "00")
  ) {
    preciseFraction = (original[4] ?? "").slice(0, 6);
  }

  return `${hours}:${minutes}:${seconds ?? "00"}${preciseFraction ? `.${preciseFraction}` : ""}`;
}

export function databaseValueFromDisplay(
  spec: CellEditorSpec,
  display: unknown,
): string | null {
  if (display === null || display === undefined) {
    return null;
  }

  if (spec.kind === "text") {
    return toEditorInput(spec, display);
  }

  return fromEditorInput(spec, toEditorInput(spec, display), display);
}

// An editor that was opened and left untouched must not write a value back.
// The exception is a NULL textual cell: saving an empty box is a deliberate
// change to an empty string once the user has actually edited the field.
export function isUnchangedCellValue(
  spec: CellEditorSpec,
  original: unknown,
  value: string | null,
  touched: boolean,
): boolean {
  if (original === null || original === undefined) {
    if (spec.kind === "text" && value === "") {
      return !touched;
    }
    return value === null;
  }

  return value === databaseValueFromDisplay(spec, original);
}

export function isValidEditorInput(spec: CellEditorSpec, input: string): boolean {
  switch (spec.kind) {
    case "text":
      return true;
    case "date":
      return normalizeDate(input) !== null;
    case "datetime":
      return normalizeDatetime(spec, input) !== null;
    case "time":
      return normalizeTime(input) !== null;
  }
}

// Normalizes the accepted spellings to the editor's canonical form. The
// canonical form carries no zone; an explicit zone is converted to UTC only
// when the column itself keeps one, and is otherwise treated as decoration on
// a wall-clock value.
function normalizeDate(input: string): string | null {
  const match = DATE_INPUT.exec(input.trim());
  if (!match || !validDate(match[1], match[2], match[3])) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function normalizeTime(input: string): string | null {
  const match = TIME_INPUT.exec(input.trim());
  if (!match || !validClock(match[1], match[2], match[3] ?? "00")) {
    return null;
  }
  const [, hours, minutes, seconds, fraction] = match;
  return `${hours}:${minutes}:${seconds ?? "00"}${fraction ? `.${fraction}` : ""}`;
}

function normalizeDatetime(spec: CellEditorSpec, input: string): string | null {
  const match = DATETIME_FLEX.exec(input.trim());
  if (!match) {
    return null;
  }

  const [
    ,
    year,
    month,
    day,
    hours,
    minutes,
    secondsValue,
    fraction,
    zone,
    sign,
    offsetHours,
    offsetMinutes,
  ] = match;
  const seconds = secondsValue ?? "00";
  if (!validDate(year, month, day) || !validClock(hours, minutes, seconds)) {
    return null;
  }

  let offset = 0;
  if (zone && zone.toUpperCase() !== "Z") {
    const zoneHours = Number(offsetHours);
    const zoneMinutes = Number(offsetMinutes ?? "0");
    if (zoneHours > 23 || zoneMinutes > 59) {
      return null;
    }
    offset = (sign === "-" ? -1 : 1) * (zoneHours * 60 + zoneMinutes);
  }

  let yearValue = Number(year);
  let monthValue = Number(month);
  let dayValue = Number(day);
  let hourValue = Number(hours);
  let minuteValue = Number(minutes);
  let secondValue = Number(seconds);

  if (spec.tzAware && zone && offset !== 0) {
    const instant = new Date(0);
    instant.setUTCFullYear(yearValue, monthValue - 1, dayValue);
    instant.setUTCHours(hourValue, minuteValue, secondValue, 0);
    instant.setTime(instant.getTime() - offset * 60_000);

    yearValue = instant.getUTCFullYear();
    monthValue = instant.getUTCMonth() + 1;
    dayValue = instant.getUTCDate();
    hourValue = instant.getUTCHours();
    minuteValue = instant.getUTCMinutes();
    secondValue = instant.getUTCSeconds();
  }

  const date = `${pad(yearValue, 4)}-${pad(monthValue, 2)}-${pad(dayValue, 2)}`;
  const time = `${pad(hourValue, 2)}:${pad(minuteValue, 2)}:${pad(secondValue, 2)}`;
  return `${date}T${time}${fraction ? `.${fraction}` : ""}`;
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0");
}

function validDate(year: string, month: string, day: string): boolean {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day)
  );
}

function validClock(hours: string, minutes: string, seconds: string): boolean {
  return (
    Number(hours) >= 0 &&
    Number(hours) <= 23 &&
    Number(minutes) >= 0 &&
    Number(minutes) <= 59 &&
    Number(seconds) >= 0 &&
    Number(seconds) <= 59
  );
}

// Estimates whether the rendered value fits the column without ellipsis. The
// grid uses a monospace font, so a character count is reliable enough.
export function cellFitsWidth(display: string, width: number): boolean {
  if (display.includes("\n") || display.includes("\r")) {
    return false;
  }
  return displayWidth(display) * 7.85 + 24 <= width;
}

// Structured values are edited as a document, not as one line in a grid cell.
// Temporal values also need their dedicated input, whatever their width.
export function cellEditNeedsModal(
  spec: CellEditorSpec,
  value: unknown,
  width: number,
): boolean {
  if (spec.kind !== "text") {
    return true;
  }
  if (value !== null && typeof value === "object") {
    return true;
  }
  return !cellFitsWidth(cellEditorText(value), width);
}
