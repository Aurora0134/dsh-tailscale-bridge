/**
 * Host half of the dsh-tailscale-bridge bundle.
 *
 * One capability: publish this Harness's loopback Web listener onto the
 * operator's Tailscale tailnet and hand back a URL the phone can open without
 * typing anything. The bridge itself is `tailscale serve`, which terminates
 * TLS with a certificate Tailscale issues and reverse-proxies to the local
 * port; this plugin only drives that command and reports what it finds.
 *
 * Nothing here mints credentials. The Host authentication plugin contributes
 * the application URL carrying this process's launch token through the
 * `webserver/entry-url` event, and the Harness mints the browser cookie itself
 * when that URL is opened.
 *
 * @module dsh-tailscale-bridge
 */

import { execFile } from 'node:child_process'
import { qrModules, modulesToPath } from './qr.js'
import {
  CLI_TIMEOUT_MS,
  driveServe,
  findCli,
  readServe,
  readTailnet,
  targetsPort,
} from './tailscale.js'

/** Loader row id, plugin name, and the settings namespace the browser half writes. */
export const name = 'dsh-tailscale-bridge'

/** Exact Fetch route the plugin page reads and writes. */
export const ROUTE_PATH = '/api/tailscale-bridge'

/** How long a status read is reused before the CLI is asked again. */
const STATE_TTL_MS = 2000

/**
 * State shared with the registered route.
 *
 * The route outlives one plugin mount: it is registered against the Connection
 * service, so a remount finds the path already taken. Routing through this
 * holder keeps the surviving closure pointed at the current bridge instead of
 * a disposed one.
 * @type {{ current: object | undefined }}
 */
const shared = { current: undefined }

/**
 * The route registration currently held on a Connection service, if any.
 *
 * A remount must not register twice — the second call throws on the duplicate
 * path — but it must still repoint {@link shared} at the live bridge. Tracking
 * the live registration rather than catching the throw keeps a genuine
 * registration failure visible, and clearing it in the disposer is what lets a
 * later mount claim the path again after an unmount released it.
 * @type {{ connection: object, dispose: () => void } | undefined}
 */
let live

/**
 * Run one command and collect its result without throwing on a non-zero exit.
 * @param {string} command - executable to run.
 * @param {string[]} args - arguments.
 * @returns {Promise<object>} the result; `missing` marks an absent executable.
 */
function run(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const missing = error !== null && (error.code === 'ENOENT' || error.code === 'EACCES')
      resolve({
        ok: error === null,
        code: error === null ? 0 : typeof error.code === 'number' ? error.code : null,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        missing,
      })
    })
  })
}

/**
 * Ask this process's own listener for the route with a foreign Host header.
 *
 * The fence runs before authentication, so the status code separates the two
 * failures the operator must be told apart: 403 means the tailnet name is not
 * declared, 401 means it is and only a credential is missing. Every other
 * answer means the check could not be made.
 * @param {number | undefined} port - the Harness listener's port.
 * @param {string | undefined} domain - this machine's tailnet name.
 * @returns {Promise<string>} `accepted`, `declared`, or `unreachable`.
 */
async function selfCheck(port, domain) {
  if (port === undefined || domain === undefined) return 'unreachable'
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 5000)
  try {
    const response = await fetch('http://127.0.0.1:' + String(port) + ROUTE_PATH, {
      method: 'GET',
      headers: { host: domain },
      signal: abort.signal,
    })
    await response.arrayBuffer()
    if (response.status === 403) return 'declared'
    return 'accepted'
  } catch {
    return 'unreachable'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Read the launch-token application URL contributed for this bridge's base URL.
 *
 * `webserver/entry-url` is the Host's public extension point for signed entry
 * URLs: authentication plugins append entries for the supplied base URL. The
 * launch token stays inside this synchronous exchange and the status held in
 * memory; the bridge never logs or stores it.
 * @param {object} ctx - host context that emits the event.
 * @param {object} webServer - the WebServer instance serving as event subject.
 * @param {string} baseUrl - the tailnet application root.
 * @returns {string | undefined} the same-origin entry carrying one token.
 */
function launchUrl(ctx, webServer, baseUrl) {
  const entries = []
  ctx.emit(webServer, 'webserver/entry-url', baseUrl, entries)
  const root = new URL(baseUrl)
  for (const entry of entries) {
    if (typeof entry?.url !== 'string') continue
    let url
    try {
      url = new URL(entry.url)
    } catch {
      continue
    }
    if (url.origin !== root.origin || url.pathname !== root.pathname) continue
    const tokens = url.searchParams.getAll('token')
    if (tokens.length === 1 && tokens[0] !== '') return url.href
  }
  return undefined
}

/**
 * One bridge instance bound to a live Connection and Web server pair.
 */
class Bridge {
  /**
   * @param {object} ctx - host context that reads the two services.
   */
  constructor(ctx) {
    this.ctx = ctx
    this.cached = undefined
    this.cachedAt = 0
    this.qrCache = undefined
  }

  /**
   * The current Web listener port.
   * @returns {number | undefined} the port, or undefined before the bind.
   */
  port() {
    try {
      return this.ctx.get('webServer')?.port
    } catch {
      return undefined
    }
  }

  /**
   * Read the tailnet name and remember it in the Connection trust list.
   *
   * The trust list is copied into the service at activation, so a deployment
   * that never named the tailnet host cannot be repaired through configuration
   * from here; the array itself is consulted per request, which is why the
   * name is written into it and the result is then proved by the self-check.
   * @param {object | undefined} connection - the Connection service.
   * @param {string | undefined} domain - this machine's tailnet name.
   * @returns {boolean} whether the name is present in the list.
   */
  trust(connection, domain) {
    if (connection === undefined || domain === undefined) return false
    const list = connection.trustedHosts
    if (!Array.isArray(list)) return false
    if (!list.includes(domain)) list.push(domain)
    return list.includes(domain)
  }

  /**
   * Claim the tailnet name before anyone asks for the page.
   *
   * Reading the page is itself a request over the tailnet, so a name that only
   * entered the trust list during that read would arrive too late: the fence
   * would answer 403 and the page would never load to perform the read. This
   * runs once at activation, and the failure is not fatal — {@link read} still
   * retries and the page reports what the fence said.
   * @returns {Promise<void>} resolves after the attempt, whatever it found.
   */
  async prime() {
    const connection = this.ctx.get('connection')
    const tailnet = await readTailnet(run, await findCli(run))
    this.trust(connection, tailnet.domain)
  }

  /**
   * Compose the full status the page renders.
   * @returns {Promise<object>} the status document.
   */
  async read() {
    const cli = await findCli(run)
    const tailnet = await readTailnet(run, cli)
    const serve = await readServe(run, cli, tailnet.domain)
    const connection = this.ctx.get('connection')
    const webServer = this.ctx.get('webServer')
    const port = this.port()
    const declared = this.trust(connection, tailnet.domain)
    const fence = declared ? await selfCheck(port, tailnet.domain) : 'unreachable'

    const url = tailnet.domain !== undefined && webServer !== undefined
      ? launchUrl(this.ctx, webServer, 'https://' + tailnet.domain + '/')
      : undefined

    return {
      cli: cli !== undefined,
      tailnet: {
        state: tailnet.state,
        domain: tailnet.domain,
        ipv4: tailnet.ipv4,
      },
      serve: {
        published: serve.published,
        port: serve.port,
        matches: targetsPort(serve.target, port),
      },
      listener: { port },
      fence: { declared, state: fence },
      url,
    }
  }

  /**
   * Status, served from a short-lived cache so one page render costs one CLI run.
   * @param {boolean} fresh - bypass the cache.
   * @returns {Promise<object>} the status document.
   */
  async state(fresh = false) {
    const now = Date.now()
    if (!fresh && this.cached !== undefined && now - this.cachedAt < STATE_TTL_MS) return this.cached
    const value = await this.read()
    this.cached = value
    this.cachedAt = now
    return value
  }

  /**
   * Symbol for the current URL, rebuilt only when the URL changes.
   * @param {string | undefined} url - the signed-in application URL.
   * @returns {object | undefined} the symbol, as version, size, and an SVG path.
   */
  symbol(url) {
    if (url === undefined) return undefined
    if (this.qrCache !== undefined && this.qrCache.url === url) return this.qrCache.symbol
    let symbol
    try {
      const built = qrModules(url, { ecLevel: 'M' })
      symbol = { version: built.version, size: built.size, path: modulesToPath(built.modules) }
    } catch {
      symbol = undefined
    }
    this.qrCache = { url, symbol }
    return symbol
  }

  /**
   * Apply one page action and return the refreshed status.
   * @param {string} action - `refresh`, `publish`, or `withdraw`.
   * @returns {Promise<object>} the status document, with `failure` set when the CLI refused.
   */
  async act(action) {
    if (action === 'publish' || action === 'withdraw') {
      const cli = await findCli(run)
      const port = this.port()
      if (cli === undefined) return { ...(await this.state(true)), failure: 'cli-missing' }
      if (port === undefined) return { ...(await this.state(true)), failure: 'listener-unbound' }
      const result = await driveServe(run, cli, port, action === 'publish' ? 'on' : 'off')
      const next = await this.state(true)
      return result.ok ? next : { ...next, failure: 'serve-failed' }
    }
    return this.state(true)
  }
}

/**
 * Register the Host half.
 * @param {object} ctx Cordis context
 */
export function apply(ctx) {
  /** The Host logger is optional: without it a diagnostic is dropped silently. */
  let logger
  try {
    logger = ctx.get?.('logger')
  } catch {
    logger = undefined
  }

  ctx.inject(['connection', 'webServer'], (child) => {
    const bridge = new Bridge(child)
    shared.current = bridge

    const route = {
      path: ROUTE_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const current = shared.current
        if (current === undefined) return Response.json({ cli: false, failure: 'inactive' }, { status: 503 })
        try {
          if (request.method === 'GET') {
            const state = await current.state()
            return Response.json({ ...state, qr: current.symbol(state.url) })
          }
          const body = await request.json().catch(() => ({}))
          const action = typeof body?.action === 'string' ? body.action : 'refresh'
          const state = await current.act(action)
          return Response.json({ ...state, qr: current.symbol(state.url) })
        } catch (error) {
          logger?.warn?.('dsh-tailscale-bridge: ' + String(error?.message ?? error))
          return Response.json({ cli: false, failure: 'internal' }, { status: 500 })
        }
      },
    }

    const connection = child.connection
    if (live !== undefined && live.connection === connection) {
      logger?.debug?.('dsh-tailscale-bridge: status route already claimed; repointed the shared bridge')
      return
    }

    child.effect(() => {
      const dispose = connection.fetch.register(route)
      live = { connection, dispose }
      return () => {
        if (live?.connection === connection) live = undefined
        dispose()
      }
    }, 'dsh-tailscale-bridge: status route')

    bridge.prime().catch((error) => {
      logger?.warn?.('dsh-tailscale-bridge: trust prime failed: ' + String(error?.message ?? error))
    })
  })
}
