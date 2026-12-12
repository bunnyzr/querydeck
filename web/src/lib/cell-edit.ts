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
const DATETIME_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/;
const TIME_INPUT = /^(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/;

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

  if (type === "datetime") {
    return { kind: "datetime", tzAware: false, dialect };
  }

  if (type === "time" || type === "time without time zone") {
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
      return `${date}T${time}${fraction ? `.${fraction.slice(0, 3)}` : ""}`;
    }
    case "time": {
      const match = TIME_VALUE.exec(text);
      if (!match) {
        return "";
      }
      const [, hours, minutes, seconds, fraction] = match;
      return `${hours}:${minutes}${seconds ? `:${seconds}` : ""}${
        fraction ? `.${fraction.slice(0, 3)}` : ""
      }`;
    }
    default:
      return text;
  }
}

// Converts the value in the editor back to the text the database should
// receive. Fractional seconds that the browser input cannot show are kept when
// the visible time is unchanged, so opening and saving a value never drops
// precision.
export function fromEditorInput(
  spec: CellEditorSpec,
  input: string,
  originalDisplay: unknown,
): string {
  if (spec.kind === "text" || spec.kind === "date") {
    return input;
  }

  if (spec.kind === "datetime") {
    const match = DATETIME_INPUT.exec(input);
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
      preciseFraction = original[5] ?? "";
    }

    const time = `${hours}:${minutes}:${seconds ?? "00"}`;
    const suffix = preciseFraction ? `.${preciseFraction}` : "";

    if (spec.dialect === "postgres" && spec.tzAware) {
      return `${date}T${time}${suffix}Z`;
    }

    return `${date} ${time}${suffix}`;
  }

  const match = TIME_INPUT.exec(input);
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
    preciseFraction = original[4] ?? "";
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
    return cellEditorText(display);
  }

  return fromEditorInput(spec, toEditorInput(spec, display), display);
}

export function isValidEditorInput(spec: CellEditorSpec, input: string): boolean {
  switch (spec.kind) {
    case "text":
      return true;
    case "date": {
      const match = DATE_INPUT.exec(input);
      return Boolean(match) && validDate(match![1], match![2], match![3]);
    }
    case "datetime": {
      const match = DATETIME_INPUT.exec(input);
      return (
        Boolean(match) &&
        validDate(match![1], match![2], match![3]) &&
        validClock(match![4], match![5], match![6] ?? "00")
      );
    }
    case "time": {
      const match = TIME_INPUT.exec(input);
      return Boolean(match) && validClock(match![1], match![2], match![3] ?? "00");
    }
  }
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
  return displayWidth(display) * 6.9 + 24 <= width;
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

function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u.test(
      char,
    )
      ? 2
      : 1;
  }
  return width;
}
