// What the Main Bot did for the user lately and is doing now, for the quick box (dsh-qiao-desktop,
// knowledge-base spec 2026-12-23-qiao-quick-is-xiaoqiao-design.md): 「昨天那个 PPT 标题太长了」 said there is
// about a file made in the Main Bot's own chat, which the quick box knew nothing of.
//
// Put together from what the host has: the files the Bot handed over in its own chat (qiao/bot-files.js)
// and the task board's tasks that began there (qiao/board.js), at work or finished. No model is called.
// Not here: groups, other Bots' own chats, a task stopped, a file no longer on disk.
// A user who never opened Bot mode has no team: nothing is loaded for them (as qiao/search-api.js).
import { existsSync } from 'node:fs'

export const WORK_KEPT = 8
export const WORK_MS = 7 * 24 * 60 * 60 * 1000
const WHAT_MAX = 80

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = text => [...flat(text)].slice(0, WHAT_MAX).join('')

/**
 * One row per file, or per task at work: `{ id, what, title?, at, state: 'doing' | 'done', path?, name?, sessionId? }`, newest
 * first and what is at work before all. title: the board's short name for a task at work, which has no file yet (without a
 * name to go by, the quick box took 「方案不用写了」 right half as often).  files: rt.qiaoBotFiles' rows; board: open tasks and finished ones. Pure.
 */
export function workRows({ files = [], board = [], botId, now = Date.now(), keep = WORK_KEPT }) {
  const mine = board.filter(task => task?.origin?.botId === botId && task.origin.roomId === undefined && task.stopped !== true)
  const doing = mine.filter(task => task.done !== true)
    .map(task => ({ id: `task:${task.id}`, what: clip(task.ask || task.title), ...(task.title ? { title: clip(task.title) } : {}), at: task.at ?? now, state: 'doing' }))
  const titles = new Map()
  for (const task of mine) for (const file of task.files ?? []) if (!titles.has(file.path) && task.title) titles.set(file.path, task.title)
  const made = files.filter(file => file.missing !== true && now - file.time <= WORK_MS)
    .map(file => ({
      id: `file:${file.path}`, what: clip(titles.get(file.path) || file.ask || file.description || file.name), at: file.time, state: 'done',
      path: file.path, name: file.name, sessionId: file.sessionId,
    }))
  return [...doing.sort((a, b) => b.at - a.at), ...made.sort((a, b) => b.at - a.at)].filter(row => row.what !== '').slice(0, keep)
}

export function install(rt) {
  rt.qiaoRecentWork = async () => {
    if (typeof rt.statePath !== 'string' || !existsSync(rt.statePath)) return []
    await rt.load()
    const botId = rt.state?.mainBotIds?.[0]
    if (botId === undefined || rt.botOf?.(botId) === undefined) return []
    const { files } = await rt.qiaoBotFiles(botId)
    return workRows({ files, board: [...rt.qiaoBoardView?.() ?? [], ...rt.qiaoBoardDoneView?.() ?? []], botId })
  }
}
