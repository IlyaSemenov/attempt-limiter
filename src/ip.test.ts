import { expect, test } from "bun:test"

import { getIpKey } from "./ip"

test("keeps an IPv4 address", () => {
  expect(getIpKey("192.0.2.1")).toBe("192.0.2.1")
})

test.each([
  ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
  ["2001:db8:1:2::", "2001:db8:1:2::/64"],
  ["2001:db8::1", "2001:db8::/64"],
  ["2001:db8:0:1::1", "2001:db8:0:1::/64"],
  ["1::2:3:4:5:6", "1:0:0:2::/64"],
  ["::1:2:3:4:5", "0:0:0:1::/64"],
  ["::1", "::/64"],
  ["::", "::/64"],
])("groups the IPv6 address %s by its network", (ip, key) => {
  expect(getIpKey(ip)).toBe(key)
})

test.each([
  "2001:db8:0:a::1",
  "2001:DB8:0:A::1",
  "2001:0db8:0000:000a:0000:0000:0000:0001",
  "2001:db8::a:0:0:0:1",
  "2001:db8:0:a::192.0.2.1",
])("gives one key for the spelling %s of an IPv6 network", ip => {
  expect(getIpKey(ip)).toBe("2001:db8:0:a::/64")
})

test.each([
  "::ffff:192.0.2.1",
  "::FFFF:192.0.2.1",
  "::ffff:c000:201",
  "::FFFF:C000:0201",
  "0:0:0:0:0:ffff:192.0.2.1",
  "0000:0000:0000:0000:0000:ffff:c000:0201",
])("converts the IPv4-mapped address %s to IPv4", ip => {
  expect(getIpKey(ip)).toBe("192.0.2.1")
})

test.each([
  ["::ffff:0.0.0.0", "0.0.0.0"],
  ["::ffff:255.255.255.255", "255.255.255.255"],
])("converts the boundary IPv4-mapped address %s", (ip, key) => {
  expect(getIpKey(ip)).toBe(key)
})

test.each([
  ["an IPv4-compatible address", "::192.0.2.1", "::/64"],
  ["an IPv4-translated address", "::ffff:0:192.0.2.1", "::/64"],
  ["a NAT64 address", "64:ff9b::192.0.2.1", "64:ff9b::/64"],
  ["an IPv6 address with a nonzero fifth group", "::1:ffff:192.0.2.1", "::/64"],
])("does not classify %s as IPv4-mapped", (_, ip, key) => {
  expect(getIpKey(ip)).toBe(key)
})

test.each([
  ["fe80::1%eth0", "fe80::/64"],
  ["fe80::1%", "fe80::/64"],
  ["fe80::1%a/b\n%c", "fe80::/64"],
  ["::ffff:192.0.2.1%eth0", "192.0.2.1"],
])("ignores the zone of %j", (ip, key) => {
  expect(getIpKey(ip)).toBe(key)
})

test.each([
  "",
  "unknown",
  "100%",
  "192.0.2.1:80",
  "[2001:db8::1]",
  "[2001:db8::1]:80",
  " 2001:db8::1",
  "2001:db8::1\n",
  "2001:db8::1]/[",
  "2001:db8::1::2",
  "1:2:3:4:5:6:7:8:9",
])("keeps %j, which is not an IP address", value => {
  expect(getIpKey(value)).toBe(value)
})
