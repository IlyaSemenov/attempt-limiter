// A consumer module of the package: the declarations of its exports must name the types of the package.

import { createAttemptLimiter, createMemoryStore, defineLimit, withFallback } from "attempt-limiter"
import { getIpKey } from "attempt-limiter/ip"
import { createTestAttemptLimiter } from "attempt-limiter/testing"

export const loginLimit = defineLimit("login", { by: ["ip", "email"], failures: 1, per: "15m" })

export const store = withFallback(createMemoryStore(), createMemoryStore(), {
  pause: "30s",
  onError() {},
})

export const limiter = createAttemptLimiter({ store })

export const testLimiter = createTestAttemptLimiter()

export function startLogin(ip: string, email: string) {
  return limiter.start([loginLimit], { ip: getIpKey(ip), email })
}

export function findTestLogins() {
  return testLimiter.attemptsFor(loginLimit)
}
