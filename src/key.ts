import type { Limit } from "./limit"

/** A value of a context attribute. */
export type AttributeValue = string | number

/**
 * Builds the storage key of the counter of `limit` selected by `context`, throwing when an attribute is missing or unsupported.
 *
 * Every counter of one namespace and scope shares a Redis Cluster hash tag, so that one script can access them all.
 */
export function createCounterKey(
  limit: Limit,
  context: Readonly<Record<string, unknown>>,
  namespace: string | undefined,
): string {
  // An omitted scope gives a shorter list, unlike an empty one; an explicitly undefined scope is rejected as a likely mistake of the caller.
  const scope = "scope" in context ? [readAttribute(context, "scope")] : []
  const hashTag = encode([namespace ?? null, ...scope])
  const counter = encode([
    limit.name,
    limit.by.map(attribute => [attribute, readAttribute(context, attribute)]),
  ])
  return `attempt-limiter:v1:{${hashTag}}:${counter}`
}

function readAttribute(
  context: Readonly<Record<string, unknown>>,
  attribute: string,
): AttributeValue {
  const value = context[attribute]
  if (typeof value === "string" || Number.isFinite(value)) {
    return value as AttributeValue
  }
  // The value can be personal data, so the message omits it.
  throw new TypeError(`Context attribute "${attribute}" must be a string or a finite number`)
}

/** Encodes a value without collisions and without the braces that delimit a Redis hash tag. */
function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}
