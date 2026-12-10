import { defineLimit } from "./limit"
import { createTestAttemptLimiter } from "./testing"

const ipLimit = defineLimit("ip", { by: ["ip"], failures: 10, per: "1m" })
const emailLimit = defineLimit("email", { by: ["email"], failures: 5, per: "1m" })
const loginLimit = defineLimit("login", { by: ["ip", "email"], attempts: 5, per: "1m" })

const limiter = createTestAttemptLimiter()

// Attempts with a limit
const loginContext = limiter.attemptsFor(loginLimit)[0]!.context
const loginAttributes: (string | number)[] = [loginContext.ip, loginContext.email]
void loginAttributes

// @ts-expect-error The limit does not require `email`.
void limiter.attemptsFor(ipLimit)[0]!.context.email

// Attempts with one of several limits
const anyContext = limiter.attemptsFor(Math.random() > 0.5 ? ipLimit : emailLimit)[0]!.context

// @ts-expect-error The attempt can have only `email`.
void anyContext.ip

// @ts-expect-error The attempt can have only `ip`.
void anyContext.email
