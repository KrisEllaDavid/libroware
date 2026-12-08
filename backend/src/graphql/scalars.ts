import { GraphQLError, GraphQLScalarType, Kind } from "graphql";

/**
 * ISO-8601 in and out.
 *
 * Before this scalar, dates were declared as String and a JavaScript Date
 * serialised to an epoch-milliseconds string ("1796759158280"), which
 * `new Date()` in the browser cannot parse: every "joined" or "added" date in
 * the UI rendered as a dash, and the book form could not read a publication year.
 */
export const DateTimeScalar = new GraphQLScalarType<Date | null, string | null>({
  name: "DateTime",
  description: "An ISO-8601 date-time string.",

  serialize(value) {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "string" || typeof value === "number") {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
    throw new GraphQLError(`DateTime cannot represent ${String(value)}`);
  },

  parseValue(value) {
    if (typeof value !== "string") throw new GraphQLError("DateTime must be an ISO-8601 string");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new GraphQLError(`Invalid DateTime: ${value}`);
    return date;
  },

  parseLiteral(ast) {
    if (ast.kind !== Kind.STRING) throw new GraphQLError("DateTime must be an ISO-8601 string");
    const date = new Date(ast.value);
    if (Number.isNaN(date.getTime())) throw new GraphQLError(`Invalid DateTime: ${ast.value}`);
    return date;
  },
});
