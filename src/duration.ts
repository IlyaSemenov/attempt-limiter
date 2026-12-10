/** A positive whole number of milliseconds, seconds, minutes, hours, or days, such as `"500ms"`, `"30s"`, or `"15m"`. */
export type Duration = `${number}${keyof typeof unitMs}`

const unitMs = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

const maxDurationMs = 365 * unitMs.d

/** Converts a duration to milliseconds, throwing when it is malformed or longer than 365 days. */
export function parseDuration(duration: Duration): number {
  const [, quantity, unit] = /^([1-9]\d*)(ms|s|m|h|d)$/.exec(duration) ?? []
  const durationMs = Number(quantity) * unitMs[unit as keyof typeof unitMs]
  // An unmatched duration gives NaN, which fails the comparison too.
  if (!(durationMs <= maxDurationMs)) {
    throw new TypeError(
      `Invalid duration ${JSON.stringify(duration)}: use a positive whole number with a unit of ms, s, m, h, or d, up to 365d`,
    )
  }
  return durationMs
}
