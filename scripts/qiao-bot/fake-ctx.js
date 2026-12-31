// DSH's `attachments` service for generic files, in memory. Reads come back in small
// chunks that split characters, as a stream may. With `dir`, each saved file is also
// written there, at the path fileHostPath gives.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function fakeAttachments({ dir } = {}) {
  const files = new Map()
  const hostPath = ref => (dir === undefined ? undefined : join(dir, ref.attachmentId.slice('sha256:'.length), ref.name))
  return {
    files,
    async saveFile({ data, name }) {
      const ref = { attachmentId: `sha256:${files.size + 1}`, name, bytes: data.length }
      files.set(ref.attachmentId, data)
      const path = hostPath(ref)
      if (path !== undefined) {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, data)
      }
      return ref
    },
    async saveFileStream({ data, name }) {
      const parts = []
      for await (const chunk of data) parts.push(Buffer.from(chunk))
      return this.saveFile({ data: Buffer.concat(parts), name })
    },
    fileHostPath: hostPath,
    async* readFileStream(ref) {
      const data = files.get(ref.attachmentId)
      if (data === undefined) throw new Error('no such file')
      for (let at = 0; at < data.length; at += 1001) yield data.subarray(at, at + 1001)
    },
  }
}

export function fakeApproval(outcome = 'allowed-once') {
  const requests = []
  return {
    requests,
    async request(request) {
      requests.push(request)
      return typeof outcome === 'function' ? outcome(requests.length, request) : outcome
    },
  }
}

// A stand-in for the plugin context that records what apply() registers, in order,
// without starting any service.
export function fakeContext({ services = {} } = {}) {
  const calls = []
  const disposers = []
  const registeredTools = new Map()
  const guards = []
  // Listeners by event name, in registration order.
  const listeners = new Map()
  const sections = new Map()
  const ctx = {
    calls,
    registeredTools,
    guards,
    listeners,
    sections,
    logger: { warn() {}, info() {} },
    // cordis' fiber: dsh 0.2.2's own listeners (dsh-time-context) call
    // ctx.fiber.assertActive() before they do anything.
    fiber: { assertActive() {} },
    get: name => services[name],
    on(name, listener, options) {
      calls.push(`on ${name}${options?.prepend ? ' (prepend)' : ''}`)
      listeners.set(name, [...(listeners.get(name) ?? []), listener])
      return () => {}
    },
    // Calls the plain listeners of an event; middleware (with `next`) is not run.
    emit(name, payload) {
      for (const listener of listeners.get(name) ?? []) {
        if (listener.length < 2) listener(payload)
      }
    },
    // emit, but waits for async listeners — for paths like agent/created whose
    // work must finish before the test goes on.
    async emitAsync(name, payload) {
      for (const listener of listeners.get(name) ?? []) {
        if (listener.length < 2) await listener(payload)
      }
    },
    // An Agent handle for sessionId whose own tool scope feeds the same map the
    // global registrations use — how agent.ctx.tools.register looks to the host.
    scopeAgent(sessionId) {
      return {
        id: sessionId,
        session: { id: sessionId },
        ctx: {
          tools: { register: (tool) => { registeredTools.set(tool.name, tool); return () => {} } },
          effect: () => {},
          on: () => () => {},
        },
      }
    },
    effect(execute, label) {
      calls.push(`effect ${label}`)
      const dispose = execute()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    // Settles once every cleanup has, including the writes some of them wait for.
    dispose() {
      return Promise.allSettled(disposers.splice(0).reverse().map(dispose => dispose()))
    },
    tools: {
      register(tool) {
        calls.push(`tool ${tool.name}`)
        registeredTools.set(tool.name, tool)
        return () => {}
      },
      guard(guard) {
        calls.push('tools guard')
        guards.push(guard)
        return () => {}
      },
      schemas: () => [],
    },
    systemPrompt: {
      section(section) {
        calls.push(`prompt ${section.name} ${section.order}`)
        sections.set(section.name, section)
        return () => {}
      },
    },
    connection: {
      fetch: {
        register(route) {
          calls.push(`route ${route.methods.join(',')} ${route.path}`)
          return () => {}
        },
      },
    },
    llm: { listProviders: () => [] },
  }
  return ctx
}
