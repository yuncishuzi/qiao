// Testing an MCP server and signing in to a remote one, for the MCP servers Qiao keeps
// (src/host/capabilities.js, 扩展 → MCP 服务器).
//
// Qiao mounts its servers itself, one @deepseek-ai/dsh-mcp-client instance per Agent or one
// for every Session, so a server can be given to chosen Bots only. Testing a server and
// OAuth are dsh-mcp-client's McpClientHost: probe(config) connects, lists the tools and
// closes without mounting; authorization(config, changed) drives one sign-in (the attempt's
// view carries `authorizationUrl` while it waits for the browser, and dsh's own web server
// takes the callback), and the grant lands in dsh's credential store under the config's
// oauth.credentialKey, where every mounted instance with that key reads it. The MCP manager
// makes its host the same way (new McpClientHost(ctx)); Qiao's is provided in its own
// isolated slot (ctx.isolate), so the two do not collide over the service name.
// Sign-out deletes the grant record (dsh-credentials parseCredentialKey + credentials.deleteRecord),
// as mcpManager.signOut does for its own servers.
import { dshImport } from './load.js'

/** The credential key of a Qiao server's OAuth grant (dsh-mcp-client requires the `mcp-client/` prefix). */
export const oauthCredentialKey = name => `mcp-client/qiao-${name}`

/**
 * @param ctx the plugin context (its services: authorization, webServer, credentials).
 */
export function createMcpHost(ctx) {
  let host
  const hostOf = async () => {
    if (host === undefined) {
      const { McpClientHost } = await dshImport('@deepseek-ai/dsh-mcp-client')
      if (typeof McpClientHost !== 'function') throw new Error('this dsh has no McpClientHost')
      host = new McpClientHost(ctx.isolate('mcpClientHost'))
    }
    return host
  }
  /** The OAuth owners of the sign-ins under way, by server name. */
  const owners = new Map()

  return {
    /**
     * Connect, list the tools and close, without mounting.
     * @returns {{ ok: true, toolNames: string[], truncated: boolean } | { ok: false, stage: string, message: string }}
     */
    async probe(config, { signal, timeoutMs = 20_000 } = {}) {
      const h = await hostOf()
      const resolved = h.validate(config, ['qiao', config.serverName])
      const result = await h.probe(resolved, { signal, timeoutMs })
      return result.ok
        ? { ok: true, toolNames: result.toolNames ?? [], truncated: result.truncated === true }
        : { ok: false, stage: result.stage, message: String(result.message ?? 'failed') }
    },
    /**
     * Start (or return the one under way) the sign-in of a remote OAuth server.
     * @param {string} name the Qiao server name (owners are kept per name).
     * @param config its resolved client config, with `oauth`.
     * @param {() => void} [changed] called when the attempt moves on.
     * @returns the attempt view: { id, phase, authorizationUrl?, lastError? }.
     */
    async authorize(name, config, changed = () => {}) {
      const h = await hostOf()
      let owner = owners.get(name)
      if (owner === undefined || owner.key !== JSON.stringify(config)) {
        if (owner !== undefined) await this.forget(name)
        owner = { key: JSON.stringify(config), auth: h.authorization(h.validate(config, ['qiao', config.serverName]), changed) }
        owners.set(name, owner)
      }
      return owner.auth.start()
    },
    /** The sign-in under way, or undefined. */
    authorization(name) {
      return owners.get(name)?.auth.current()
    },
    async cancel(name) {
      const owner = owners.get(name)
      const id = owner?.auth.current()?.id
      if (id !== undefined) await owner.auth.cancel?.(id)
    },
    /** Drop a server's sign-in owner (its config changed or it was removed). */
    async forget(name) {
      const owner = owners.get(name)
      owners.delete(name)
      if (owner === undefined) return
      try {
        owner.auth.retire?.()
        await owner.auth.dispose?.()
      } catch {}
    },
    /** Delete the server's saved grant: the next connection needs a new sign-in. */
    async signOut(name) {
      await this.forget(name)
      const credentials = ctx.get?.('credentials')
      if (typeof credentials?.deleteRecord !== 'function') throw new Error('this dsh has no credential store')
      const { parseCredentialKey } = await dshImport('@deepseek-ai/dsh-credentials')
      await credentials.deleteRecord(parseCredentialKey(oauthCredentialKey(name)))
    },
    async dispose() {
      for (const name of [...owners.keys()]) await this.forget(name)
    },
  }
}

/** Whether a mount failed for want of a sign-in (dsh-mcp-client's McpAuthorizationRequired). */
export function needsAuthorization(error) {
  for (let e = error; e; e = e.cause) if (e?.code === 'MCP_AUTHORIZATION_REQUIRED' || /MCP OAuth requires authorization/.test(String(e?.message ?? ''))) return true
  return false
}
