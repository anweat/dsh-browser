// Preloaded into every host process of the suite. Nothing may leave this machine, and the OpenCLI daemon of the machine's user is never
// contacted: its port leads to the fake daemon. `plain.fixture.test` stands for an ordinary public site and leads to the fixture server.
import dns from 'node:dns'
import fs from 'node:fs'
import net from 'node:net'
import { syncBuiltinESMExports } from 'node:module'

const REAL_DAEMON_PORT = 19825, PLAIN_HOST = 'plain.fixture.test', PLAIN_IP = '203.0.113.10'
const site = Number(process.env.IT_SITE_PORT), daemon = Number(process.env.IT_DAEMON_PORT)
const loopback = host => !host || host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host.startsWith('127.')

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const holder = Array.isArray(args[0]) ? args[0] : args
  const options = holder[0]
  if (options && typeof options === 'object' && !options.path) {
    const host = options.host ?? options.hostname
    if (host === PLAIN_HOST || host === PLAIN_IP) holder[0] = { ...options, host: '127.0.0.1', hostname: '127.0.0.1', port: site, lookup: undefined }
    else if (!loopback(host)) {
      fs.appendFileSync(process.env.IT_BLOCKED_LOG, JSON.stringify({ at: Date.now(), host, port: options.port }) + '\n')
      process.nextTick(() => this.destroy(Object.assign(new Error(`blocked by the integration guard: ${host}`), { code: 'ECONNREFUSED' })))
      return this
    } else if (Number(options.port) === REAL_DAEMON_PORT) holder[0] = { ...options, port: daemon }
  }
  return connect.apply(this, args)
}
const lookup = dns.promises.lookup
dns.promises.lookup = (host, options) => host === PLAIN_HOST
  ? Promise.resolve(options?.all ? [{ address: PLAIN_IP, family: 4 }] : { address: PLAIN_IP, family: 4 })
  : lookup(host, options)
syncBuiltinESMExports()
