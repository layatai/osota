import { expect, test } from 'bun:test'
import { matchesDevice } from './tailscale-menu'

test('device search matches display name, hostname, DNS and either address family', () => {
  const device = { name: 'work-mac-2', hostname: 'Work Mac', dnsName: 'work-mac-2.example.ts.net',
    addresses: ['100.64.0.12', 'fd7a:115c:a1e0::f'], online: true }
  for (const query of ['', 'WORK-MAC-2', 'work mac', 'example.ts.net ', '100.64', 'FD7A:115c']) {
    expect(matchesDevice(device, query)).toBe(true)
  }
  expect(matchesDevice(device, 'something else')).toBe(false)
  expect(matchesDevice({ name: 'offline', online: false }, '100.64')).toBe(false)
})
