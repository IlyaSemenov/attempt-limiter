// Uses the modules of the consumer through their emitted declarations; each checked call stays on one line, where every version of TypeScript reports its error.

import { findTestLogins, limiter, loginLimit, startLogin } from "../declarations/login.js"

const attempt = await startLogin("127.0.0.1", "a@example.com")
if (!attempt.allowed) {
  const retryAfter: number = attempt.retryAfter
  void retryAfter
}

const email: string | number | undefined = findTestLogins()[0]?.context.email
void email

void limiter.start([loginLimit], { ip: "127.0.0.1", email: "a@example.com" })

// @ts-expect-error The context lacks `email`.
void limiter.start([loginLimit], { ip: "127.0.0.1" })
