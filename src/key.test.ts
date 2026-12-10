import { expect, test } from "bun:test"

import { createCounterKey } from "./key"
import { defineLimit } from "./limit"

const limit = defineLimit("limit", { by: ["ip"], attempts: 1, per: "1m" })

/** Returns the part of a key that selects its Redis Cluster hash slot. */
function getHashTag(key: string) {
  return /\{(.+?)\}/.exec(key)?.[1]
}

test("has a stable format", () => {
  const key = createCounterKey(limit, { ip: "1.1.1.1", scope: "tenant" }, "app")

  expect(key).toMatch(/^attempt-limiter:v1:\{[\w-]+\}:[\w-]+$/)
  expect(
    key
      .match(/[\w-]{10,}/g)!
      .map(part => Buffer.from(part, "base64url").toString())
      .slice(-2),
  ).toEqual(['["app","tenant"]', '["limit",[["ip","1.1.1.1"]]]'])
})

test("has the same hash tag for limits of one namespace and scope", () => {
  const otherLimit = defineLimit("other", { by: ["email"], attempts: 1, per: "1m" })
  const context = { ip: "{a}", email: "}b{", scope: "}{" }

  const hashTag = getHashTag(createCounterKey(limit, context, "{app}"))

  expect(hashTag).toBeString()
  expect(getHashTag(createCounterKey(otherLimit, context, "{app}"))).toBe(hashTag)
})

test("is different for every combination of namespace and scope", () => {
  const combinations = [undefined, "", "a"].flatMap(namespace =>
    [{}, { scope: "" }, { scope: "a" }, { scope: 1 }, { scope: "1" }].map(
      scope => [namespace, scope] as const,
    ),
  )

  const keys = combinations.map(([namespace, scope]) =>
    createCounterKey(limit, { ip: "a", ...scope }, namespace),
  )

  expect(new Set(keys).size).toBe(combinations.length)
})

test.each([undefined, null, NaN, Infinity, true, {}, [["a"]], 1n, new String("a")])(
  "rejects %p as an attribute without exposing it",
  value => {
    const message = 'Context attribute "ip" must be a string or a finite number'
    expect(() => createCounterKey(limit, { ip: value }, undefined)).toThrow(message)
  },
)

test("rejects a missing attribute", () => {
  expect(() => createCounterKey(limit, {}, undefined)).toThrow(TypeError)
})

test("rejects an attribute that the context only inherits from Object", () => {
  const inherited = defineLimit("limit", { by: ["constructor"], attempts: 1, per: "1m" })

  expect(() => createCounterKey(inherited, {}, undefined)).toThrow(TypeError)
})

test("rejects an undefined scope", () => {
  expect(() => createCounterKey(limit, { ip: "a", scope: undefined }, undefined)).toThrow(TypeError)
})
