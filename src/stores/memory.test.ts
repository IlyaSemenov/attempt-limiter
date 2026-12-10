import { describe, expect, test } from "bun:test"

import { controlClock } from "../../tests/clock"

import type { MemoryCounter } from "./memory"
import { createMemoryStore, createStoreWithCounters } from "./memory"

function createEntry(key: string, windowMs: number) {
  return { key, capacity: 1, windowMs, releaseOnSuccess: true }
}

test("removes expired counters of other keys", async () => {
  using clock = controlClock()
  const counters = new Map<string, MemoryCounter>()
  const store = createStoreWithCounters(counters)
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
  const store = createStoreWithCounters(new Map())
  await store.reserve([createEntry("key", 1000)])

  clock.advance(1000)

  expect((await store.reserve([createEntry("key", 1000)])).allowed).toBe(true)
  expect((await store.reserve([createEntry("key", 1000)])).allowed).toBe(false)
})

test("does not create a counter for a denied reservation", async () => {
  const counters = new Map<string, MemoryCounter>()
  const store = createStoreWithCounters(counters)
  await store.reserve([createEntry("exhausted", 1000)])

  await store.reserve([createEntry("new", 1000), createEntry("exhausted", 1000)])

  expect([...counters.keys()]).toEqual(["exhausted"])
})

test("keeps a counter of no points until its window expires", async () => {
  using clock = controlClock()
  const counters = new Map<string, MemoryCounter>()
  const store = createStoreWithCounters(counters)
  const reservation = await store.reserve([createEntry("key", 1000)])
  const { expiresAt } = counters.get("key")!

  clock.advance(500)
  if (reservation.allowed) {
    await reservation.release()
  }

  expect(counters.get("key")).toEqual({ count: 0, expiresAt })
})

describe("clear", () => {
  test("removes all counters", async () => {
    using _clock = controlClock()
    const store = createMemoryStore()
    const entries = [createEntry("key1", 1000), createEntry("key2", 1000)]
    await store.reserve(entries)

    store.clear()

    expect((await store.reserve(entries)).allowed).toBe(true)
  })

  test("prevents releases of earlier reservations from affecting later ones", async () => {
    using _clock = controlClock()
    const store = createMemoryStore()
    const reservation = await store.reserve([createEntry("key", 1000)])
    if (!reservation.allowed) {
      throw new Error("The reservation is denied")
    }
    store.clear()
    await store.reserve([createEntry("key", 1000)])

    await reservation.release()

    expect((await store.reserve([createEntry("key", 1000)])).allowed).toBe(false)
  })
})
