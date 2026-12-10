import { findTestLogins, loginLimit, startLogin, testLimiter } from "./login.ts"

const allowed = await startLogin("127.0.0.1", "a@example.com")
const denied = await startLogin("127.0.0.1", "a@example.com")
await testLimiter.start([loginLimit], { ip: "127.0.0.1", email: "a@example.com" })

console.log(
  JSON.stringify({
    allowed: allowed.allowed,
    denied,
    testEmails: findTestLogins().map(attempt => attempt.context.email),
  }),
)
