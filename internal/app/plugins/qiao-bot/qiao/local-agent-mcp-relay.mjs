// Qiao's MCP server over stdio, for an agent that takes no HTTP MCP (local-agents spec §8.2): the agent
// starts this with Qiao's node; each JSON-RPC line it writes goes to Qiao's local server
// (local-agent-mcp.js) with the chat's token, and each answer comes back as a line.
import { createInterface } from 'node:readline'

const url = process.env.QIAO_AGENT_MCP_URL
const token = process.env.QIAO_AGENT_MCP_TOKEN
const write = message => process.stdout.write(`${JSON.stringify(message)}\n`)
const fail = (id, message) => { if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32603, message } }) }

// Requests in flight, stopped when the agent closes the pipe.
const running = new Set()

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }
  const stop = new AbortController()
  running.add(stop)
  void (async () => {
    try {
      if (!url || !token) throw new Error('Qiao is not reachable')
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
        body: line,
        signal: stop.signal,
      })
      const text = await response.text()
      if (response.status === 202 || text === '') return
      let answer
      try {
        answer = JSON.parse(text)
      } catch {
        throw new Error(`Qiao answered ${response.status}`)
      }
      // Qiao refused the request as a whole (401, 413…): the error is this request's, so the agent can match it.
      if (!Array.isArray(answer) && answer?.error !== undefined && (answer.id === null || answer.id === undefined)) {
        if (message?.id !== undefined && message?.id !== null) write({ ...answer, id: message.id })
        return
      }
      for (const item of Array.isArray(answer) ? answer : [answer]) write(item)
    } catch (error) {
      if (!stop.signal.aborted) fail(message?.id, String(error?.message ?? error))
    } finally {
      running.delete(stop)
    }
  })()
}).on('close', () => {
  for (const stop of running) stop.abort()
})
