import type { Connection, SchemaNode, SourceType } from "@/api/types";

export function quoteIdentifier(value: string, source: SourceType): string {
  const quote = source === "mysql" ? "`" : '"';
  return quote + value.split(quote).join(quote + quote) + quote;
}

function nodePathSegment(node: SchemaNode): string {
  const separator = node.id.indexOf(":");
  return separator >= 0 ? node.id.slice(separator + 1) : node.name;
}

export function nodeDatabase(connection: Connection, node: SchemaNode): string {
  const metaDatabase = node.meta?.database;
  if (typeof metaDatabase === "string" && metaDatabase) {
    return metaDatabase;
  }

  const segment = nodePathSegment(node);
  const separator = segment.indexOf(".");
  if (separator > 0) {
    return segment.slice(0, separator);
  }

  return connection.database;
}

export function nodeSchema(node: SchemaNode): string {
  const metaSchema = node.meta?.schema;
  if (typeof metaSchema === "string" && metaSchema) {
    return metaSchema;
  }

  const segment = nodePathSegment(node);
  const separator = segment.indexOf(".");
  if (separator > 0) {
    return segment.slice(0, separator);
  }

  return "public";
}
