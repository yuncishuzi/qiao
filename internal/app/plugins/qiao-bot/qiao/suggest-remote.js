// Input prediction for the user's phone (Bot spec §24, dsh-qiao-suggest). The prediction runs on this
// computer: dsh-qiao-suggest asks the light model with the chat's last lines. The phone reaches only the
// relayed api/bot endpoints (dsh-qiao-remote), so it asks here and this hands the request to that plugin
// in the same dsh (globalThis[Symbol.for('qiao.suggest.host')]). Only a prediction for a transcript the
// phone gives; the switch is read here (off: nothing), never changed from afar.

export const SUGGEST_HOST = Symbol.for('qiao.suggest.host')
const MAX_LINES = 40

export function install(rt, options = {}) {
  const hostOf = options.host ?? (() => globalThis[SUGGEST_HOST])
  rt.suggestRemote = async (body, signal) => {
    const host = hostOf()
    if (typeof host?.handle !== 'function') return { text: '' }
    const settings = await host.handle({ op: 'settings' }, signal).catch(() => null)
    if (settings?.enabled === false) return { text: '' }
    const key = String(body?.key ?? '').slice(0, 200)
    const transcript = (Array.isArray(body?.transcript) ? body.transcript : []).slice(-MAX_LINES)
      .filter(line => line && (line.role === 'user' || line.role === 'assistant') && typeof line.text === 'string')
      .map(line => ({ role: line.role, ...(typeof line.name === 'string' ? { name: line.name.slice(0, 64) } : {}), text: line.text }))
    if (key === '' || transcript.length === 0) return { text: '' }
    const value = await host.handle({ op: 'predict', key: `remote:${key}`, transcript }, signal)
    return { text: typeof value?.text === 'string' ? value.text : '' }
  }
}
