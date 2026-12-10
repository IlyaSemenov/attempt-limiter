import { describe, expect, test } from "bun:test"

import type { LimitOptions } from "./limit"
import { defineLimit, isSameLimit } from "./limit"

const options = { by: ["ip"], failures: 5, per: "1m" } as const

describe("defineLimit", () => {
  test("normalizes a limit of failures", () => {
    expect(defineLimit("limit", options)).toEqual({
      name: "limit",
      by: ["ip"],
      counts: "failures",
      capacity: 5,
      windowMs: 60_000,
    })
  })

  test("normalizes a limit of attempts", () => {
    expect(defineLimit("limit", { by: [], attempts: 1, per: "2s" })).toEqual({
      name: "limit",
      by: [],
      counts: "attempts",
      capacity: 1,
      windowMs: 2000,
    })
  })

  test("does not depend on later changes of the options", () => {
    const by = ["ip"]
    const limit = defineLimit("limit", { ...options, by })

    by.push("email")

    expect(limit.by).toEqual(["ip"])
  })

  test("rejects an empty name", () => {
    expect(() => defineLimit("", options)).toThrow(TypeError)
  })

  test.each([
    ["no capacity", { failures: undefined }],
    ["two capacities", { attempts: 5 }],
    ["zero capacity", { failures: 0 }],
    ["negative capacity", { failures: -1 }],
    ["fractional capacity", { failures: 1.5 }],
    ["unsafe capacity", { failures: 2 ** 53 }],
    ["infinite capacity", { failures: Infinity }],
    ["non-numeric capacity", { failures: "5" }],
    ["invalid duration", { per: "0s" }],
    ["missing attributes", { by: undefined }],
    ["a string of attributes", { by: "ip" }],
    ["an empty attribute", { by: [""] }],
    ["a non-string attribute", { by: [1] }],
    ["duplicate attributes", { by: ["ip", "ip"] }],
    ["the reserved attribute", { by: ["scope"] }],
  ])("rejects %s", (_, override) => {
    expect(() => defineLimit("limit", { ...options, ...override } as LimitOptions)).toThrow(
      TypeError,
    )
  })
})

describe("isSameLimit", () => {
  const limit = defineLimit("limit", options)

  test("accepts an identical definition", () => {
    expect(isSameLimit(limit, defineLimit("limit", options))).toBe(true)
  })

  test.each([
    ["name", defineLimit("other", options)],
    ["kind", defineLimit("limit", { by: ["ip"], attempts: 5, per: "1m" })],
    ["capacity", defineLimit("limit", { ...options, failures: 6 })],
    ["window", defineLimit("limit", { ...options, per: "2m" })],
    ["attributes", defineLimit("limit", { ...options, by: ["email"] })],
    ["number of attributes", defineLimit("limit", { ...options, by: ["ip", "email"] })],
  ])("rejects another %s", (_, other) => {
    expect(isSameLimit(limit, other)).toBe(false)
  })
})
