import { spyOn } from "bun:test"

/** Replaces the monotonic clock with one that only a test moves forward, until disposed. */
export function controlClock() {
  // Whole numbers add up without rounding errors.
  let now = 0
  const spy = spyOn(performance, "now").mockImplementation(() => now)

  return {
    advance(ms: number) {
      now += ms
    },
    [Symbol.dispose]() {
      spy.mockRestore()
    },
  }
}
