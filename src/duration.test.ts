import { expect, test } from "bun:test"

import type { Duration } from "./duration"
import { parseDuration } from "./duration"

test.each([
  ["250ms", 250],
  ["30s", 30_000],
  ["15m", 900_000],
  ["2h", 7_200_000],
  ["365d", 31_536_000_000],
] satisfies [Duration, number][])("parses %s", (duration, ms) => {
  expect(parseDuration(duration)).toBe(ms)
})

test.each([
  "",
  "m",
  "15",
  "0s",
  "-1s",
  "1.5h",
  "1e3s",
  "015m",
  "15 m",
  "15M",
  "1h30m",
  "15m\n",
  "366d",
  `${"9".repeat(400)}s`,
  60,
  undefined,
])("rejects %p", duration => {
  expect(() => parseDuration(duration as Duration)).toThrow(TypeError)
})
