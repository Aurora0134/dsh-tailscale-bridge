/**
 * Everything this plugin knows about the Tailscale CLI, kept free of process
 * and context wiring so it can be exercised without a running Harness.
 *
 * The caller supplies the command runner. Production passes one that spawns the
 * binary; a test passes a table of canned answers. Nothing here throws on a
 * non-zero exit: an absent or unhappy CLI is an answer, not an exception.
 *
 * @module dsh-tailscale-bridge/tailscale
 */

/** Ceiling on one Tailscale CLI invocation. */
export const CLI_TIMEOUT_MS = 15000

/**
 * Candidates for the CLI, tried in order. A PATH lookup covers every platform
 * whose installer puts the command on it; the fixed paths cover the packaged
 * builds that do not.
 */
export const CLI_CANDIDATES = [
  'tailscale',
  'C:\\Program Files\\Tailscale\\tailscale.exe',
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/bin/tailscale',
  '/usr/local/bin/tailscale',
]

/**
 * Parse one JSON document, tolerating a CLI that printed nothing.
 * @param {string} text - raw standard output.
 * @returns {object | undefined} the parsed document.
 */
export function parseJson(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return undefined
  try {
    const value = JSON.parse(trimmed)
    return value !== null && typeof value === 'object' ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Tailnet identity of this machine, read from `tailscale status --json`.
 * @param {{ ok: boolean, stdout: string }} result - the command result.
 * @returns {{ state: string, domain?: string, ipv4?: string, certDomains: string[] }} the identity.
 */
export function interpretTailnet(result) {
  const status = parseJson(result?.stdout)
  if (status === undefined) return { state: result?.ok === true ? 'unknown' : 'unreachable', certDomains: [] }
  const self = status.Self
  const rawDomain = typeof self?.DNSName === 'string' ? self.DNSName : ''
  const ipv4 = Array.isArray(self?.TailscaleIPs)
    ? self.TailscaleIPs.find((entry) => typeof entry === 'string' && !entry.includes(':'))
    : undefined
  return {
    state: typeof status.BackendState === 'string' ? status.BackendState : 'unknown',
    domain: rawDomain.endsWith('.') ? rawDomain.slice(0, -1) : rawDomain || undefined,
    ipv4,
    certDomains: Array.isArray(self?.CertDomains) ? self.CertDomains : [],
  }
}

/**
 * The proxy published for this machine, read from `tailscale serve status --json`.
 * @param {{ stdout: string }} result - the command result.
 * @param {string | undefined} domain - this machine's tailnet name.
 * @returns {{ published: boolean, port?: number, target?: string }} the proxy.
 */
export function interpretServe(result, domain) {
  const config = parseJson(result?.stdout)
  const web = config?.Web
  if (web === undefined || web === null || typeof web !== 'object') return { published: false }
  const keys = Object.keys(web)
  const chosen = keys.find((key) => domain !== undefined && key.startsWith(domain + ':')) ?? keys[0]
  if (chosen === undefined) return { published: false }
  const handler = web[chosen]?.Handlers?.['/']
  const target = typeof handler?.Proxy === 'string' ? handler.Proxy : undefined
  const colon = chosen.lastIndexOf(':')
  const port = colon === -1 ? undefined : Number(chosen.slice(colon + 1))
  return {
    published: target !== undefined,
    port: Number.isFinite(port) ? port : 443,
    target,
  }
}

/**
 * Whether a published proxy points at the port this process listens on.
 * @param {string | undefined} target - proxy target as Tailscale recorded it.
 * @param {number | undefined} port - the Harness listener's port.
 * @returns {boolean} true when they agree.
 */
export function targetsPort(target, port) {
  if (target === undefined || port === undefined) return false
  try {
    return Number(new URL(target).port) === port
  } catch {
    return false
  }
}

/**
 * Arguments that publish or withdraw the proxy for one port.
 * @param {number} port - the Harness listener's port.
 * @param {'on' | 'off'} mode - which way to drive `tailscale serve`.
 * @returns {string[]} the CLI arguments.
 */
export function serveArgs(port, mode) {
  return mode === 'on'
    ? ['serve', '--bg', '--set-path', '/', String(port)]
    : ['serve', '--set-path', '/', 'off']
}

/**
 * Locate the Tailscale CLI.
 * @param {(command: string, args: string[]) => Promise<object>} run - command runner.
 * @returns {Promise<string | undefined>} the first candidate that answers.
 */
export async function findCli(run) {
  for (const candidate of CLI_CANDIDATES) {
    const probe = await run(candidate, ['version'])
    if (probe.missing !== true) return candidate
  }
  return undefined
}

/**
 * Read the tailnet identity, or report why it could not be read.
 * @param {(command: string, args: string[]) => Promise<object>} run - command runner.
 * @param {string | undefined} cli - the CLI path.
 * @returns {Promise<object>} the identity; `state` is `missing` without a CLI.
 */
export async function readTailnet(run, cli) {
  if (cli === undefined) return { state: 'missing', certDomains: [] }
  return interpretTailnet(await run(cli, ['status', '--json']))
}

/**
 * Read the published proxy.
 * @param {(command: string, args: string[]) => Promise<object>} run - command runner.
 * @param {string | undefined} cli - the CLI path.
 * @param {string | undefined} domain - this machine's tailnet name.
 * @returns {Promise<object>} whether a proxy exists, its port, and its target.
 */
export async function readServe(run, cli, domain) {
  if (cli === undefined) return { published: false }
  return interpretServe(await run(cli, ['serve', 'status', '--json']), domain)
}

/**
 * Publish or withdraw the proxy for this machine.
 * @param {(command: string, args: string[]) => Promise<object>} run - command runner.
 * @param {string} cli - the CLI path.
 * @param {number} port - the Harness listener's port.
 * @param {'on' | 'off'} mode - which way to drive `tailscale serve`.
 * @returns {Promise<{ ok: boolean, detail?: string }>} the outcome.
 */
export async function driveServe(run, cli, port, mode) {
  const result = await run(cli, serveArgs(port, mode))
  if (result.ok === true) return { ok: true }
  const detail = (String(result.stderr ?? '').trim() || String(result.stdout ?? '').trim()).split('\n')[0]
  return { ok: false, detail: detail === '' ? undefined : detail }
}
