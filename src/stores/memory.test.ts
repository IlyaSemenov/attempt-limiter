import { expect, test } from "bun:test"

import { controlClock } from "../../tests/clock"

import type { MemoryCounter } from "./memory"
import { createMemoryStore } from "./memory"

function createEntry(key: string, windowMs: number) {
  return { key, capacity: 1, windowMs, releaseOnSuccess: true }
}

test("removes expired counters of other keys", async () => {
  using clock = controlClock()
  const counters = new Map<string, MemoryCounter>()
  const store = createMemoryStore(counters)
  for (let i = 0; i < 100; i++) {
    await store.reserve([createEntry(`short-${i}`, 1000)])
  }
  await store.reserve([createEntry("long", 600_000)])

  clock.advance(120_000)
  await store.reserve([createEntry("new", 1000)])

  expect([...counters.keys()]).toEqual(["long", "new"])
})

test("replaces an expired counter before its removal", async () => {
  using clock = controlClock()
  const store = createMemoryStore(new Map())
  await store.reserve([createEntry("key", 1000)])

  clock.advance(1000)

  expect((await store.reserve([createEntry("key", 1000)])).allowed).toBe(true)
  expect((await store.reserve([createEntry("key", 1000)])).allowed).toBe(false)
})

test("does not create a counter for a denied reservation", async () => {
  const counters = new Map<string, MemoryCounter>()
  const store = createMemoryStore(counters)
  await store.reserve([createEntry("exhausted", 1000)])

  await store.reserve([createEntry("new", 1000), createEntry("exhausted", 1000)])

  expect([...counters.keys()]).toEqual(["exhausted"])
})

test("keeps a counter of no points until its window expires", async () => {
  using clock = controlClock()
  const counters = new Map<string, MemoryCounter>()
  const store = createMemoryStore(counters)
  const reservation = await store.reserve([createEntry("key", 1000)])
  const { expiresAt } = counters.get("key")!

  clock.advance(500)
  if (reservation.allowed) {
    await reservation.release()
  }

  expect(counters.get("key")).toEqual({ count: 0, expiresAt })
})
