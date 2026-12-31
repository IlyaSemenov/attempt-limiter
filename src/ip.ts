import { isIPv6 } from "node:net"

/**
 * Returns the value by which to count attempts from the IP address of a client.
 *
 * - An IPv4 address stays as it is.
 * - An IPv4-mapped IPv6 address, such as `::ffff:192.0.2.1`, becomes the IPv4 address.
 * - Any other IPv6 address becomes its `/64` network, such as `2001:db8::/64`, because a client usually has a whole network of this size.
 *   The spelling of the address and its zone, such as `%eth0`, do not affect the result.
 * - Any other string stays as it is, such as `unknown` or an address with a port, so remove the port first.
 */
export function getIpKey(ip: string): string {
  // `isIPv6` rejects some zones, such as `%eth_0`, which would leave the address ungrouped.
  const address = ip.replace(/%.*/s, "")
  if (!isIPv6(address)) {
    return ip
  }

  const groups = parseGroups(address)
  if (groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff) {
    return groups
      .slice(6)
      .flatMap(group => [group >> 8, group & 0xff])
      .join(".")
  }

  // The 4 groups after the network are zeros, so `::` always replaces them together with the zeros right before them.
  const network = groups.slice(0, 4)
  while (network.at(-1) === 0) {
    network.pop()
  }
  return `${network.map(group => group.toString(16)).join(":")}::/64`
}

/**
 * Returns the 8 groups of a valid IPv6 address without a zone.
 *
 * It does not use `URL`, which in Bun 1.4.5 rejects some valid addresses, such as `1:2:3:4::192.0.2.1`.
 */
function parseGroups(address: string): number[] {
  const [start = [], end = []] = address.split("::").map(part => part.split(":").flatMap(parsePart))
  return [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end]
}

/** Returns one group for a hexadecimal part of an IPv6 address, two for an embedded IPv4 address, and none for an empty part. */
function parsePart(part: string): number[] {
  if (part === "") {
    return []
  }
  if (part.includes(".")) {
    const [a = 0, b = 0, c = 0, d = 0] = part.split(".").map(Number)
    return [(a << 8) | b, (c << 8) | d]
  }
  return [parseInt(part, 16)]
}
