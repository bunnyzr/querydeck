import type { SourceType } from "@/api/types";

const COMPACT_CLAUSES = new Set([
  "SELECT",
  "SELECT ALL",
  "SELECT DISTINCT",
  "SELECT DISTINCTROW",
  "FROM",
  "WHERE",
  "GROUP BY",
  "HAVING",
  "WINDOW",
  "ORDER BY",
  "LIMIT",
  "OFFSET",
  "RETURNING",
  "VALUES",
  "SET",
  "ON DUPLICATE KEY UPDATE",
  "INSERT INTO",
  "WITH",
]);

const MAX_INLINE_WIDTH = 100;

export async function formatSQL(source: string, sourceType: SourceType): Promise<string> {
  const { format } = await import("sql-formatter");
  const formatted = format(source, {
    language: sourceType === "mysql" ? "mysql" : "postgresql",
    keywordCase: "upper",
    tabWidth: 2,
    linesBetweenQueries: 2,
  });

  return compactClauses(formatted, sourceType === "mysql");
}

// sql-formatter's standard and tabular styles both put every clause value on
// its own line. Join short, flat clauses back together so LIMIT 100 stays on
// one line, while lists and nested expressions keep their indentation. This
// pass only moves line breaks between tokens; strings and comments are never
// rewritten.
function compactClauses(formatted: string, mysql: boolean): string {
  const lines = formatted.split("\n");
  const protectedLine = protectedLines(formatted, mysql);
  const compacted: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const clause = line.trim();
    const indent = line.length - line.trimStart().length;

    if (protectedLine[index] || !COMPACT_CLAUSES.has(clause)) {
      compacted.push(line);
      continue;
    }

    let next = index + 1;
    const content: string[] = [];
    let flat = true;

    while (next < lines.length) {
      const candidate = lines[next];
      if (candidate.trim() === "") {
        break;
      }

      const candidateIndent = candidate.length - candidate.trimStart().length;
      if (candidateIndent <= indent) {
        break;
      }

      if (candidateIndent !== indent + 2 || protectedLine[next]) {
        flat = false;
        break;
      }

      content.push(candidate.trim());
      next += 1;
    }

    if (!flat || content.length === 0) {
      compacted.push(line);
      continue;
    }

    const compact = `${" ".repeat(indent)}${clause} ${content.join(" ")}`;
    if (compact.length > MAX_INLINE_WIDTH) {
      compacted.push(line);
      continue;
    }

    compacted.push(compact);
    index = next - 1;
  }

  return compacted.join("\n");
}

// Joining lines is only safe outside comments and strings. A line that starts
// inside one, ends inside one, or contains a comment is left untouched.
function protectedLines(formatted: string, mysql: boolean): boolean[] {
  const lines = formatted.split("\n");
  const protectedLine = new Array<boolean>(lines.length).fill(false);
  let state: "normal" | "single" | "double" | "backtick" | "block" = "normal";
  let dollarTag = "";
  let blockDepth = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const startsProtected = state !== "normal" || dollarTag !== "" || blockDepth > 0;
    let hasComment = false;
    let position = 0;

    while (position < line.length) {
      if (dollarTag !== "") {
        const close = line.indexOf(dollarTag, position);
        if (close === -1) {
          position = line.length;
        } else {
          position = close + dollarTag.length;
          dollarTag = "";
        }
        continue;
      }

      if (state === "block") {
        const close = line.indexOf("*/", position);
        const open = line.indexOf("/*", position);

        if (open !== -1 && (close === -1 || open < close)) {
          blockDepth += 1;
          position = open + 2;
        } else if (close === -1) {
          position = line.length;
        } else {
          blockDepth -= 1;
          position = close + 2;
          if (blockDepth === 0) {
            state = "normal";
          }
        }
        continue;
      }

      if (state === "single" || state === "double" || state === "backtick") {
        const quote = state === "single" ? "'" : state === "double" ? '"' : "`";
        if (line[position] === "\\") {
          position += 2;
        } else if (line[position] === quote) {
          if (line[position + 1] === quote) {
            position += 2;
          } else {
            state = "normal";
            position += 1;
          }
        } else {
          position += 1;
        }
        continue;
      }

      const character = line[position];
      const next = line[position + 1];

      if (character === "'" || character === '"' || character === "`") {
        state = character === "'" ? "single" : character === '"' ? "double" : "backtick";
        position += 1;
        continue;
      }

      if (character === "/" && next === "*") {
        hasComment = true;
        state = "block";
        blockDepth = 1;
        position += 2;
        continue;
      }

      if (isLineComment(line, position, mysql)) {
        hasComment = true;
        break;
      }

      if (!mysql && character === "$") {
        const previous = position > 0 ? line[position - 1] : "";
        const match = /^\$([^\s$]*)\$/.exec(line.slice(position));
        if (match && !/[\p{L}\p{N}_$]/u.test(previous)) {
          dollarTag = match[0];
          position += match[0].length;
          continue;
        }
      }

      position += 1;
    }

    protectedLine[index] =
      startsProtected ||
      state !== "normal" ||
      dollarTag !== "" ||
      blockDepth > 0 ||
      hasComment;
  }

  return protectedLine;
}

function isLineComment(line: string, position: number, mysql: boolean): boolean {
  const current = line[position];
  const next = line[position + 1];

  if (current === "-" && next === "-") {
    if (!mysql) {
      return true;
    }

    if (position + 2 >= line.length) {
      return true;
    }

    const following = line[position + 2];
    return /\s/u.test(following) || following.charCodeAt(0) <= 0x20 || following === "\u007f";
  }

  return mysql && current === "#";
}
