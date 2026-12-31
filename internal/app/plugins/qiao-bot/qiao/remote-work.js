// Work across the user's computers (Bot mode spec §20.6, §20.7 in the knowledge-base docs).
//
// Qiao's dsh-qiao-remote connects the computers signed in to the same account and
// workspace, end to end encrypted; this module is the team's side of it.
//
// On the computer that asks (A):
//  - list_devices: the user's other computers, whether they are online, and the Bots on
//    those connected to this one; those not connected yet are listed as such (§32.11.3);
//  - message_remote_bot: a Bot hands work to a Bot on another computer. It is a work
//    (handoffs.js) like message_bot's, without a Bot on this team at the other end
//    (`remote` on the work); the answer comes back as "[Reply from 家里的 iMac · 小林]"
//    and goes on with the work it was asked for, as a reply from a Bot here would. Files
//    that came with it are fetched first (in the background: the other computer only waits
//    for the answer to be taken), saved as DSH files, attached to the reply, and handed to
//    the user with the report (qiao/turn-files.js).
//    Files named in its `files` go over with it (user 12-12: 小巧 served them on the LAN
//    instead, which the other computer could not reach): one-time tokens on the same
//    `answer` route the answers use, fetched there before the request reaches the Bot.
//  - drop_queued with computer (or everyone) withdraws work handed there: without stop,
//    what a Bot there runs now for it goes on and its answer still comes; with stop that
//    ends too. Withdrawn work handed on to a Bot there is withdrawn there as well.
//  - approvals the work raises over there show here too, on the asking Bot's chat
//    (remote:<device>:<id>), and whichever computer answers first decides.
//  - work handed to a computer not connected yet waits for it (`remote.pairing` on the
//    work): Qiao asks that computer to connect (its confirm card says who hands what),
//    the work goes over once it is allowed, and when it is declined, nobody answers in
//    PAIR_WAIT_MS or the user cancels, the asking Bot gets "[Not delivered to …]". The
//    page draws the waiting card from `handoffs` in the live view.
//
// On the computer that does the work (B):
//  - the request reaches the Bot as "[Message from 公司 MacBook · 小巧]": another Bot's
//    request, never the user's own word, so everything that asks the user still asks;
//  - its answer goes back instead of to a Bot here (turns.js answerSender calls
//    rt.qiaoRemoteAnswer first); dsh-qiao-remote keeps it until the other computer is
//    back when it went offline meanwhile;
//  - files the Bot presents while it works on the request, and the deliverables written
//    for it, go back with the answer (§20.17): the answer names them by one-time tokens,
//    and the asking computer fetches each through dsh-qiao-remote's `answer` file route
//    (ANSWER_FILE_ROUTE here), by the relay or, when large, by object storage;
//  - approvals of Sessions working for it are sent to the asking computer while they wait,
//    and so are the question cards (ask_user) and key cards (request_secret) such a Bot
//    shows: a card ends the Bot's turn, so the work it was for is remembered per Session
//    from the turn that showed it. The asking computer draws those cards with this
//    computer's team (its answers go through api/bot here), on the chat of the Bot that
//    asked; a card answered either way disappears from both.
//
// dsh-qiao-remote publishes its side on globalThis[Symbol.for('qiao.remote')]
// (devices, delegate, answer, approval, approvalGone, answerApproval) and calls this
// module's handlers on globalThis[Symbol.for('qiao.bot.remote')].
import { REMOTE_ON } from './remote-on.js'
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output, QIAO_DISPATCH_PARAMS } from '../src/host/tools.js'
import { dispositionOf, publishRoutes } from './attachments.js'

export const LIST_DEVICES_TOOL = 'list_devices'
export const MESSAGE_REMOTE_TOOL = 'message_remote_bot'
export const REMOTE_APPROVAL_PREFIX = 'remote:'
const BRIDGE = Symbol.for('qiao.remote')
const MARK = Symbol.for('qiao.bot.remote')
const APPROVAL_POLL_MS = 1000
/** How long the asking computer remembers a remote work after its answer came, for cards that come after it. */
const RECENT_KEPT_MS = 24 * 60 * 60 * 1000
/** Where the asking computer fetches the files an answer brought (dsh-qiao-remote's `answer` route). */
export const ANSWER_FILE_ROUTE = '/api/bot/answer-file'
/** At most this many files go back with one answer, or over with one request. */
export const ANSWER_FILES_MAX = 9
/** How long the files of an answer can be fetched: as long as dsh-qiao-remote keeps an answer to send. */
const ANSWER_FILES_KEPT_MS = 7 * 24 * 60 * 60 * 1000
/** How long a computer not connected yet has to allow the connection (dsh-qiao-remote keeps a request as long). */
export const PAIR_WAIT_MS = 10 * 60 * 1000
const PAIR_SWEEP_MS = 15 * 1000
/** How long the page still shows how a hand-off that waited for a connection ended, and how many. */
const HANDOFFS_KEPT_MS = 7 * 24 * 60 * 60 * 1000
const HANDOFFS_KEPT = 100
/** The largest file that can go back (dsh-qiao-remote's BLOB_MAX_BYTES). */
export const ANSWER_FILE_MAX_BYTES = 1024 * 1024 * 1024

export function sizeText(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} GB`
}

// Why a file did not come over, for the Bot that asked.
const FILE_FAILURES = {
  'remote/too-large': 'too large to send between computers (over 1 GB, or over 20 MB while the large-file path is unavailable)',
  'remote/offline': 'the other computer went offline',
  'remote/not-found': 'it was no longer there',
  'remote/blob-failed': 'the upload from the other computer failed',
  'remote/blob-corrupt': 'it came over damaged',
}
const failureOf = error => FILE_FAILURES[error?.code] ?? String(error?.message ?? error ?? 'it could not be fetched')

/** The computer named `ref` among `devices` (name, ignoring case and width, or id). */
export function findDevice(devices, ref) {
  const fold = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()
  const wanted = fold(ref)
  if (wanted === '') return undefined
  return devices.find(device => device.id === ref) ?? devices.find(device => fold(device.name) === wanted)
}

/** list_devices' answer: one block per computer, its Bots under it. */
export function devicesText(devices) {
  if (devices.length === 0) return 'The user has no other computer signed in to Qiao with this account and workspace.'
  return devices.map((device) => {
    if (device.connected === false) {
      return device.online
        ? `${device.name} (online, not connected to this computer yet): it has the same team as here (shared through the cloud). You can still hand it work with ${MESSAGE_REMOTE_TOOL}; Qiao then asks the user to allow the connection on that computer first.`
        : `${device.name} (offline, not connected to this computer yet): it cannot be reached until it is back.`
    }
    const head = `${device.name} (${device.online ? 'online' : 'offline'})`
    if (!device.online) return `${head}: its Bots cannot be reached until it is back.`
    if (!Array.isArray(device.bots)) return `${head}: its Bots could not be read just now.`
    const bots = device.bots.map(bot => `  - ${bot.name}${bot.main ? ' (Main Bot)' : ''}${bot.role ? `: ${bot.role}` : ''}${bot.workDir ? ` — folder ${bot.workDir}` : ''}`)
    return [head, ...(bots.length > 0 ? bots : ['  (no Bots)'])].join('\n')
  }).join('\n')
}

export function install(rt) {
  const { ctx, state } = rt
  const refuse = (message) => { throw new Error(message) }
  const works = () => (state.works ??= {})
  const bridge = () => globalThis[BRIDGE]
  const save = () => void rt.save().catch(() => {})

  // ── Asking (A) ──────────────────────────────────────────────────────────────

  // The Bot whose Session calls a tool, and the work its turn does.
  const callerOf = exec => rt.botOf(rt.selfOf(exec.agent?.id))
  const workOfCall = exec => rt.workOf(rt.live.get(exec.agent?.id)?.info)

  if (REMOTE_ON) ctx.tools.register(defineTool({
    name: LIST_DEVICES_TOOL,
    description: 'List the user\'s other computers (signed in to Qiao with the same account and workspace): whether each is online, whether it is connected to this one yet, and the Bots on the connected ones with their jobs and folders. Use it before message_remote_bot, when the user speaks of work on another computer, or of a Bot that list_bots does not show.',
    parameters: {},
    output,
    async execute(_args, exec) {
      await rt.load()
      if (callerOf(exec) === undefined) return 'Only Bots on the team can use list_devices.'
      const remote = bridge()
      if (typeof remote?.devices !== 'function') return 'This computer is not connected to the user\'s other computers (Qiao is not signed in to the knowledge base).'
      return devicesText(await remote.devices())
    },
  }))

  if (REMOTE_ON) ctx.tools.register(defineTool({
    name: MESSAGE_REMOTE_TOOL,
    description: 'Hand work to a Bot on another of the user\'s computers (see list_devices): it works there, with that computer\'s files, browser and connectors, and its reply comes back to you later as a new "[Reply from <computer> · <Bot>]" message, like message_bot. Files it hands over there come back with the reply and reach the user with your report, so when the user wants a file from that computer, ask for the file itself. Name its Main Bot when no Bot there fits: it can make one there. The other Bot cannot see this conversation, so write a self-contained message. It treats you as another Bot, not as the user, so anything that needs the user\'s approval over there still asks. A computer not connected to this one yet can take work too: Qiao first asks the user to allow the connection on it, and the work goes over once they do. Files it needs from this computer go in files: Qiao sends them over with the work, end to end encrypted, also when the computers are on different networks. Never hand it a link to this computer or start a server for it: the other computer usually cannot reach this one.',
    parameters: {
      computer: { type: 'string', required: true, description: 'The computer\'s name from list_devices' },
      to: { type: 'string', required: true, description: 'Exact Bot name on that computer, from list_devices (on a computer not connected yet: a Bot of this team, which that computer shares)' },
      message: { type: 'string', required: true, description: 'Self-contained message; the other Bot cannot see this conversation' },
      // Qiao (Bot spec §39.5): what a hand-off says, as message_bot takes it (qiao/dispatch.js).
      done_when: QIAO_DISPATCH_PARAMS.done_when,
      limit_min: QIAO_DISPATCH_PARAMS.limit_min,
      goal: QIAO_DISPATCH_PARAMS.goal,
      task: QIAO_DISPATCH_PARAMS.task,
      tell_user: QIAO_DISPATCH_PARAMS.tell_user,
      files: { type: 'array', items: { type: 'string' }, description: `Paths of files on this computer that go over with the work (at most ${ANSWER_FILES_MAX}); the other Bot gets them attached and saved there` },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerOf(exec)
      if (sender === undefined) return `Only Bots on the team can use ${MESSAGE_REMOTE_TOOL}.`
      if (rt.groupOwners.has(exec.agent?.id)) refuse('Not sent: work for a group stays in it. Hand work to another computer from your own chat.')
      const message = String(args.message ?? '').trim()
      if (message === '') return 'Write a message to send.'
      const paths = await filesToSend(args.files, exec.agent?.session?.header?.cwd)
      const remote = bridge()
      if (typeof remote?.delegate !== 'function') refuse('Not sent: this computer is not connected to the user\'s other computers.')
      const devices = await remote.devices({ bots: false })
      const device = findDevice(devices, args.computer)
      if (device === undefined) refuse(`Not sent: no computer named "${args.computer}". The user's other computers: ${devices.map(entry => entry.name).join(', ') || 'none'}.`)
      if (!device.online) refuse(`Not sent: ${device.name} is offline, so nothing can reach it now. Tell the user; do not retry right away.`)
      const to = String(args.to ?? '').trim()
      // With the task sheet on, checked as message_bot is; the request is picked now (qiao/dispatch.js).
      const sheet = rt.qiaoDispatchCheck?.({ tool: MESSAGE_REMOTE_TOOL, args, exec, sender }) ?? {}
      if (sheet.refuse !== undefined) refuse(sheet.refuse)
      rt.qiaoDispatchPick?.(exec, sheet)
      const id = randomUUID()
      const label = `${device.name} · ${to}`
      // Under the work this turn does, or the user's request it answers (as message_bot).
      rt.openWork(id, { from: sender.id, parent: workOfCall(exec) ?? rt.qiaoRootWork?.(exec), via: exec.agent?.id, ...(sheet.spec !== undefined ? { spec: sheet.spec } : {}) })
      works()[id].remote = { device: device.id, deviceName: device.name, bot: to, label }
      // Sent from a seat in a group: work posted there waits for it (qiao/group-work.js).
      const seat = rt.groupOwners?.get(exec.agent?.id)
      if (seat !== undefined) works()[id].qiaoSeat = seat.roomId
      save()
      const sent = device.connected === false ? await pairFirst(id, device, to, message, sender.name, paths) : await handOverNow(id, device, to, message, sender.name, paths)
      rt.qiaoDispatchSent?.(exec, sheet, sender)
      return sent
    },
  }))

  // The files a hand-off takes along: full paths of files that are there, or a refusal.
  async function filesToSend(list, cwd) {
    if (list === undefined || list === null || (Array.isArray(list) && list.length === 0)) return []
    const names = (Array.isArray(list) ? list : [list]).map(entry => String(entry ?? '').trim()).filter(Boolean)
    if (names.length > ANSWER_FILES_MAX) refuse(`Not sent: at most ${ANSWER_FILES_MAX} files go with one hand-off. Put more into a zip and send that.`)
    const paths = []
    const missing = []
    for (const name of names) {
      const path = isAbsolute(name) ? resolve(name) : typeof cwd === 'string' && cwd !== '' ? resolve(cwd, name) : undefined
      const info = path === undefined ? undefined : await stat(path).catch(() => undefined)
      if (info?.isFile() !== true) missing.push(name)
      else if (info.size > ANSWER_FILE_MAX_BYTES) refuse(`Not sent: ${name} is over 1 GB, too large to send between computers.`)
      else paths.push(path)
    }
    if (missing.length > 0) refuse(`Not sent: no file at ${missing.join(', ')}. Give the full path of each file (a folder: zip it first).`)
    return [...new Set(paths)]
  }

  // Sends an open remote work over; the receipt, or an Error saying why it did not go.
  async function delegate(id, device, to, message, from, paths = []) {
    const files = await answerFiles(device.id, paths)
    const receipt = await bridge().delegate(device.id, { id, to, message, from, ...(files.length > 0 ? { files } : {}) })
    if (receipt?.ok !== true) throw new Error(receipt?.error ?? 'the other computer did not take it')
    receipt.filesNote = filesNote(device.name, paths, files, receipt)
    if (receipt.name && receipt.name !== to && works()[id]?.remote !== undefined) {
      works()[id].remote = { ...works()[id].remote, bot: receipt.name, label: `${device.name} · ${receipt.name}` }
      save()
    }
    return receipt
  }

  // What the asking Bot is told when files it named did not go: gone from this computer by
  // the time the work went, or an older Qiao there that does not take files. '' when all went.
  function filesNote(deviceName, paths, files, receipt) {
    if (paths.length === 0) return ''
    const missing = paths.filter(path => !files.some(file => file.name === basename(path))).map(path => basename(path))
    if (files.length > 0 && !(receipt?.files > 0)) return `The files did not go with it: Qiao on ${deviceName} is too old to take files. Tell the user to update Qiao there, or to send the files another way.`
    if (missing.length > 0) return `${missing.length === paths.length ? 'The files did not go with it' : `Not sent with it: ${missing.join(', ')}`}: no longer on this computer when the work went. Send ${missing.length === 1 ? 'it' : 'them'} again if still needed.`
    return ''
  }

  // message_remote_bot's answer once the work is over there.
  async function handOverNow(id, device, to, message, from, paths = []) {
    let receipt
    try {
      receipt = await delegate(id, device, to, message, from, paths)
    } catch (error) {
      rt.qiaoRowFailing?.(id, 'error')
      rt.dropWork(id)
      refuse(`Not sent: ${error?.message ?? error}`)
    }
    const name = receipt.name ?? to
    return [
      `Delivered to ${name} on ${device.name}${receipt.files > 0 ? `, with ${receipt.files === 1 ? 'the file' : `the ${receipt.files} files`} (it gets them once they are over there)` : ''}. Its reply will arrive later as a new message; do not wait for it.`,
      receipt.filesNote ?? '',
      receipt.status && receipt.status !== 'idle' ? `${name} now: ${receipt.status}.` : '',
      'Tell the user in one sentence what you handed over and that you will report back.',
    ].filter(Boolean).join(' ')
  }

  // ── Hand-offs that wait for a connection (§32.11.3) ─────────────────────────

  // How each ended, for the page's card (live `handoffs`): id → { for, computer, bot, state, at }.
  const handoffs = () => (state.qiaoHandoffs ??= {})
  const pendingOn = device => Object.entries(works()).filter(([, work]) => work.remote?.pairing !== undefined && work.from !== undefined && work.remote.device === device).sort(([, a], [, b]) => (a.at ?? 0) - (b.at ?? 0))
  // Asked in this run of Qiao: after a restart the other computer's card may still be
  // there, but the request this side made is gone, so it is asked once more.
  const askedNow = new Set()

  function settle(id, work, outcome) {
    handoffs()[id] = { for: work.from, computer: work.remote.deviceName, bot: work.remote.bot, state: outcome, at: Date.now() }
    const kept = Object.entries(handoffs()).filter(([, entry]) => Date.now() - entry.at <= HANDOFFS_KEPT_MS).sort(([, a], [, b]) => b.at - a.at).slice(0, HANDOFFS_KEPT)
    state.qiaoHandoffs = Object.fromEntries(kept)
  }

  const waitingText = (device, code) => [
    `Waiting for ${device.name} to allow the connection${code ? ` (code ${code})` : ''}: it has never been connected to this computer.`,
    `The work goes over by itself once it is allowed. If it is declined, or nobody answers within ${PAIR_WAIT_MS / 60_000} minutes, a "[Not delivered to ${device.name} · …]" message comes instead.`,
    `Tell the user in one sentence to allow it on ${device.name}${code ? `, where the same code shows` : ''}. Do not call ${MESSAGE_REMOTE_TOOL} again for this work.`,
  ].join(' ')

  async function pairFirst(id, device, to, message, from, paths = []) {
    const remote = bridge()
    if (typeof remote?.pair !== 'function') {
      rt.qiaoRowFailing?.(id, 'error')
      rt.dropWork(id)
      refuse(`Not sent: ${device.name} is not connected to this computer yet. Tell the user to connect it from 我的设备 in the account menu.`)
    }
    const waiting = pendingOn(device.id).find(([other]) => other !== id)
    let code = waiting?.[1].remote.pairing.code ?? ''
    if (waiting === undefined || !askedNow.has(device.id)) {
      let result
      try {
        result = await remote.pair(device.id, { from, to })
      } catch (error) {
        rt.qiaoRowFailing?.(id, 'error')
        rt.dropWork(id)
        refuse(`Not sent: could not ask ${device.name} to connect (${error?.code ?? error?.message ?? error}). Tell the user; do not retry right away.`)
      }
      if (result?.status === 'trusted') return handOverNow(id, device, to, message, from, paths)
      if (result?.status === 'disabled') {
        rt.qiaoRowFailing?.(id, 'error')
        rt.dropWork(id)
        refuse(`Not sent: ${device.name} does not allow access from the user's other computers. Tell the user it can be turned on there, in 我的设备.`)
      }
      if (result?.status !== 'asking') {
        rt.qiaoRowFailing?.(id, 'error')
        rt.dropWork(id)
        refuse(`Not sent: ${device.name} declined the connection. Tell the user; do not ask it again on your own.`)
      }
      askedNow.add(device.id)
      code = String(result.code ?? '')
      for (const [, other] of pendingOn(device.id)) other.remote.pairing.code = code
    }
    works()[id].remote.pairing = { code, until: Date.now() + PAIR_WAIT_MS, message, from, ...(paths.length > 0 ? { paths } : {}) }
    save()
    rt.qiaoLive?.()
    return `${waitingText(device, code)} Hand-off id: ${id}.`
  }

  // The work never went over: closed, and the Bot that handed it is told why.
  async function notDelivered(id, outcome, why) {
    const work = works()[id]
    if (work?.remote === undefined || work.from === undefined) return
    settle(id, work, outcome)
    const label = work.remote.label
    const body = `${why} Tell the user; do not ask that computer to connect again on your own.`
    const parent = rt.closeWork(id, label, body)
    await rt.save()
    rt.qiaoLive?.()
    try {
      await rt.deliver({ toId: work.from, text: body, role: 'reply', note: 'undelivered', replyTo: id, remoteLabel: label, byHost: true, ...(parent ? { work: parent } : {}) })
    } catch (error) {
      rt.warn('ds-bot: "not delivered" for %s not sent: %s', id, error)
    }
  }

  // The computer allowed the connection: what waited for it goes over, in order.
  const delivering = new Set()
  async function deliverPending(deviceId) {
    if (delivering.has(deviceId)) return
    delivering.add(deviceId)
    try {
      for (const [id, work] of pendingOn(deviceId)) {
        const { message, from, paths = [] } = work.remote.pairing
        delete work.remote.pairing
        save()
        try {
          const receipt = await delegate(id, { id: deviceId, name: work.remote.deviceName }, work.remote.bot, message, from, paths)
          settle(id, works()[id] ?? work, 'sent')
          save()
          rt.qiaoLive?.()
          // The tool call is long over: what did not go with it comes as a note.
          if (receipt.filesNote) {
            void rt.deliver({ toId: work.from, role: 'progress', note: 'remote-files', byHost: true, follow: true, text: `${work.remote.label}: the work went over once ${work.remote.deviceName} was connected. ${receipt.filesNote}` })
              .catch(error => rt.warn('ds-bot: note on files for %s not sent: %s', id, error))
          }
        } catch (error) {
          await notDelivered(id, 'failed', `[${work.remote.deviceName} was connected, but did not take the work: ${error?.message ?? error}]`)
        }
      }
    } finally {
      delivering.delete(deviceId)
    }
  }

  function failPending(deviceId, outcome) {
    const reasons = {
      declined: name => `[${name} declined the connection, so the work never reached it.]`,
      disabled: name => `[${name} does not allow access from the user's other computers, so the work never reached it.]`,
      timeout: name => `[Nobody allowed the connection on ${name} within ${PAIR_WAIT_MS / 60_000} minutes, so the work never reached it.]`,
      cancelled: name => `[The user cancelled the connection to ${name}, so the work never reached it.]`,
      offline: name => `[${name} went offline before the connection was allowed, so the work never reached it.]`,
    }
    for (const [id, work] of pendingOn(deviceId)) void notDelivered(id, outcome, reasons[outcome](work.remote.deviceName))
  }

  function onRemoteEvent(event, data) {
    const device = String(data?.device ?? '')
    if (device === '' || pendingOn(device).length === 0) return
    if (event === 'paired') void deliverPending(device)
    else if (event === 'denied') {
      askedNow.delete(device)
      failPending(device, data?.reason === 'disabled' ? 'disabled' : 'declined')
    }
  }

  // Timeouts, the subscription to dsh-qiao-remote (it may load after this plugin), and
  // asking once more after a restart.
  let watching = null
  async function sweepPairing() {
    const remote = bridge()
    if (watching === null && typeof remote?.watch === 'function') watching = remote.watch(onRemoteEvent)
    const now = Date.now()
    const devices = new Set(Object.values(works()).filter(work => work.remote?.pairing !== undefined && work.from !== undefined).map(work => work.remote.device))
    for (const device of devices) {
      const pending = pendingOn(device)
      if (pending.some(([, work]) => work.remote.pairing.until <= now)) {
        askedNow.delete(device)
        void Promise.resolve(remote?.cancelPair?.(device)).catch(() => {})
        for (const [id, work] of pending) if (work.remote.pairing.until <= now) void notDelivered(id, 'timeout', `[Nobody allowed the connection on ${work.remote.deviceName} within ${PAIR_WAIT_MS / 60_000} minutes, so the work never reached it.]`)
        continue
      }
      if (askedNow.has(device) || typeof remote?.pair !== 'function') continue
      askedNow.add(device)
      const [, first] = pending[0]
      try {
        const result = await remote.pair(device, { from: first.remote.pairing.from, to: first.remote.bot })
        if (result?.status === 'trusted') void deliverPending(device)
        else if (result?.status === 'asking') {
          for (const [, work] of pendingOn(device)) work.remote.pairing.code = String(result.code ?? '')
          save()
          rt.qiaoLive?.()
        } else failPending(device, result?.status === 'disabled' ? 'disabled' : 'declined')
      } catch (error) {
        // Not reachable now (offline, Qiao not signed in yet): asked again on the next sweep.
        askedNow.delete(device)
        if (error?.code === 'remote/unknown-device') failPending(device, 'declined')
      }
    }
  }

  // The user cancels from the waiting card.
  async function cancelHandoff(id) {
    await rt.load()
    const work = works()[id]
    if (work?.remote?.pairing === undefined) return { ok: false }
    const device = work.remote.device
    await notDelivered(id, 'cancelled', `[The user cancelled the connection to ${work.remote.deviceName}, so the work never reached it.]`)
    if (pendingOn(device).length === 0) {
      askedNow.delete(device)
      await Promise.resolve(bridge()?.cancelPair?.(device)).catch(() => {})
    }
    return { ok: true }
  }

  // What the page draws on the asking Bot's chat for hand-offs that waited for a connection.
  function handoffsView() {
    const waiting = Object.entries(works()).filter(([, work]) => work.remote?.pairing !== undefined && work.from !== undefined)
      .map(([id, work]) => ({ id, for: work.from, computer: work.remote.deviceName, bot: work.remote.bot, state: 'waiting', code: work.remote.pairing.code ?? '', until: work.remote.pairing.until }))
    const ended = Object.entries(handoffs()).filter(([id]) => works()[id]?.remote?.pairing === undefined).map(([id, entry]) => ({ id, ...entry }))
    return [...waiting, ...ended]
  }

  // The answer from the other computer: the work closes, and the reply goes to the Bot
  // that asked, on with the work it was for (as answerSender does for a Bot here).
  // Taken at once and kept with the work (the other computer waits only for that); the
  // files it names are fetched before the reply goes on, also after a restart.
  async function onAnswer({ id, text, files }) {
    await rt.load()
    const work = works()[String(id ?? '')]
    if (work?.remote === undefined || work.from === undefined) return false
    // The same answer again (sent once more after a lost acknowledgement): already taken.
    if (work.remote.answer !== undefined) return true
    const list = (Array.isArray(files) ? files : []).slice(0, ANSWER_FILES_MAX)
      .filter(file => typeof file?.token === 'string' && file.token !== '')
      .map(file => ({ token: file.token, name: String(file?.name ?? '').slice(0, 200) || 'file', size: Number(file?.size) || 0 }))
    work.remote.answer = { text: String(text ?? ''), files: list }
    await rt.save()
    void finishAnswer(String(id))
    return true
  }

  const finishing = new Set()
  async function finishAnswer(id) {
    if (finishing.has(id)) return
    finishing.add(id)
    try {
      const work = works()[id]
      const answer = work?.remote?.answer
      if (answer === undefined) return
      const label = work.remote.label
      const { refs, paths, got, failed } = await bringFiles(work.remote.device, answer.files)
      // Withdrawn while the files came: nothing goes on.
      if (works()[id]?.remote?.answer?.text !== answer.text) return
      const lines = [answer.text]
      if (got.length > 0) lines.push('', `[Files sent back with this reply: ${got.join(', ')}. They are attached below and saved on this computer; when you report to the user, Qiao hands them over with your answer.]`)
      if (failed.length > 0) lines.push('', `[Not brought over: ${failed.join('; ')}. If the user still needs ${failed.length === 1 ? 'it' : 'them'}, ask ${label} to send ${failed.length === 1 ? 'it' : 'them'} another way.]`)
      const body = lines.join('\n')
      remember(id, work)
      if (paths.length > 0) rt.qiaoReceivedFiles?.(id, paths)
      const parent = rt.closeWork(id, label, body)
      const long = await rt.attachLong(body, `Answer from ${label}.txt`)
      await rt.deliver({
        toId: work.from,
        text: long?.text ?? body,
        files: [...(long?.files ?? []), ...refs],
        ...(long?.length === undefined ? {} : { length: long.length }),
        role: 'reply',
        replyTo: id,
        remoteLabel: label,
        // The asked Bot's own answer (qiao/local-agents.js, §9.5).
        qiaoAnswer: true,
        ...(parent ? { work: parent } : {}),
      })
    } catch (error) {
      rt.warn('ds-bot: answer %s not delivered: %s', id, error)
    } finally {
      finishing.delete(id)
    }
  }

  // The files an answer names, fetched from the computer that answered and saved as DSH
  // files: `refs` go with the reply, `paths` are where they are on this computer.
  async function bringFiles(device, files, signal) {
    const out = { refs: [], paths: [], got: [], failed: [] }
    if (files.length === 0) return out
    const attachments = ctx.get?.('attachments')
    const remote = bridge()
    for (const file of files) {
      const shown = `${file.name}${file.size > 0 ? ` (${sizeText(file.size)})` : ''}`
      try {
        if (attachments?.saveFileStream === undefined) throw new Error('this computer cannot store files')
        if (typeof remote?.file !== 'function') throw Object.assign(new Error('not connected to the other computer'), { code: 'remote/offline' })
        if (signal?.aborted) throw Object.assign(new Error('withdrawn'), { code: 'remote/withdrawn' })
        const response = await remote.file(device, 'answer', new URLSearchParams({ token: file.token }).toString(), signal)
        if (!response.ok || response.body === null) {
          await response.body?.cancel().catch(() => {})
          throw Object.assign(new Error(`it was no longer there (${response.status})`), { code: response.status === 404 ? 'remote/not-found' : undefined })
        }
        const ref = await attachments.saveFileStream({ data: response.body, name: file.name })
        out.refs.push(ref)
        const path = attachments.fileHostPath?.(ref)
        if (typeof path === 'string' && path !== '') out.paths.push(path)
        out.got.push(`${ref.name ?? file.name} (${sizeText(ref.bytes ?? file.size)})`)
      } catch (error) {
        rt.warn('ds-bot: file %s from %s not fetched: %s', file.name, device, error?.code ?? error)
        out.failed.push(`${shown}: ${failureOf(error)}`)
      }
    }
    return out
  }

  // Remote works whose answer came: a card the Bot there showed with that answer (a card
  // ends its turn, and the turn's end sends the answer) still belongs to the Bot here.
  const recent = new Map()
  function remember(id, work) {
    recent.set(id, { from: work.from, remote: work.remote, at: Date.now() })
    for (const [key, entry] of recent) if (Date.now() - entry.at > RECENT_KEPT_MS) recent.delete(key)
  }
  const askedFor = (workId, fromDevice) => {
    const open = works()[String(workId ?? '')]
    const entry = open?.remote !== undefined && open.from !== undefined ? open : recent.get(String(workId ?? ''))
    return entry !== undefined && entry.remote.device === fromDevice ? entry : undefined
  }

  // Question and key cards a Bot over there shows for work from here: on the asking Bot's
  // chat, drawn by the page with that computer's team.
  const remoteCards = new Map()
  function onCard(payload, fromDevice) {
    const work = askedFor(payload?.workId, fromDevice)
    if (work === undefined || (payload.kind !== 'question' && payload.kind !== 'secret')) return false
    const id = `${fromDevice}:${payload.kind}:${payload.id}`
    remoteCards.set(id, {
      id,
      kind: payload.kind,
      for: work.from,
      device: fromDevice,
      deviceName: work.remote.deviceName,
      botId: String(payload.botId ?? ''),
      botName: String(payload.botName ?? work.remote.bot ?? ''),
      ...(payload.kind === 'question' ? { question: payload.question } : { request: payload.request }),
      at: Date.now(),
    })
    rt.qiaoLive?.()
    return true
  }
  function onCardGone(payload, fromDevice) {
    if (!remoteCards.delete(`${fromDevice}:${payload?.kind}:${payload?.id}`)) return false
    rt.qiaoLive?.()
    return true
  }

  // Approvals waiting over there for work this computer asked for: shown on the asking
  // Bot's chat, answered from here or there, whichever is first.
  const remoteApprovals = new Map()
  function onApproval(payload, fromDevice) {
    const work = askedFor(payload?.workId, fromDevice)
    if (work === undefined) return false
    const id = `${REMOTE_APPROVAL_PREFIX}${fromDevice}:${payload.id}`
    const who = `${work.remote.deviceName} · ${String(payload.bot ?? work.remote.bot)}`
    const zh = payload.display?.zh ?? payload.reason ?? ''
    const en = payload.display?.en ?? payload.reason ?? ''
    remoteApprovals.set(id, {
      id,
      sessionId: rt.chatOf(work.from),
      botId: work.from,
      tool: String(payload.tool ?? ''),
      reason: String(payload.reason ?? '').slice(0, 500),
      display: { zh: `「${who}」：${zh}`.slice(0, 600), en: `${who}: ${en}`.slice(0, 600) },
      detail: payload.detail && typeof payload.detail === 'object' ? payload.detail : {},
      at: Number(payload.at) || Date.now(),
      remote: { device: fromDevice, deviceName: work.remote.deviceName, bot: String(payload.bot ?? work.remote.bot), approvalId: String(payload.id) },
    })
    rt.qiaoLive?.()
    return true
  }
  function onApprovalGone(payload, fromDevice) {
    const id = `${REMOTE_APPROVAL_PREFIX}${fromDevice}:${payload?.id}`
    if (!remoteApprovals.delete(id)) return false
    rt.qiaoLive?.()
    return true
  }

  const baseView = rt.approvalsView
  rt.approvalsView = () => [...baseView(), ...[...remoteApprovals.values()].map(entry => ({ ...entry, answerable: true }))]
  const baseAnswer = rt.answerApproval
  rt.answerApproval = (id, choice) => {
    const entry = remoteApprovals.get(String(id ?? ''))
    if (entry === undefined) return baseAnswer(id, choice)
    if (choice !== 'allow' && choice !== 'reject') throw Object.assign(new Error('Choose allow or reject'), { code: 'bot/invalid' })
    const remote = bridge()
    if (typeof remote?.answerApproval !== 'function') throw Object.assign(new Error('Not connected to the other computer'), { code: 'bot/refused' })
    remoteApprovals.delete(entry.id)
    rt.qiaoLive?.()
    return remote.answerApproval(entry.remote.device, { id: entry.remote.approvalId, choice }).then((result) => {
      if (result?.ok === false) rt.warn('ds-bot: approval on %s not answered: %s', entry.remote.deviceName, result.error)
    }, (error) => {
      // Not delivered: the card comes back so the user can answer again (or there).
      remoteApprovals.set(entry.id, entry)
      rt.qiaoLive?.()
      rt.warn('ds-bot: approval on %s not answered: %s', entry.remote.deviceName, error)
    })
  }
  // "Always allow" is given on that computer only (§20.7).
  const baseAlways = rt.allowAlways
  if (typeof baseAlways === 'function') {
    rt.allowAlways = async (id) => {
      if (remoteApprovals.has(String(id ?? ''))) throw Object.assign(new Error('"Always allow" can only be given on the computer that runs the work'), { code: 'bot/refused' })
      return baseAlways(id)
    }
  }

  // Withdrawing work handed to another computer (drop_queued). Answers the tool's call
  // in one paragraph: what was withdrawn, what goes on there, what could not be reached.
  const fold = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()
  async function withdrawRemote({ computer, bot, all = false, stop = false, reason = '' }) {
    const remote = bridge()
    if (typeof remote?.withdraw !== 'function') refuse('This computer is not connected to the user\'s other computers.')
    let device
    if (!all) {
      device = findDevice(await remote.devices({ bots: false }), computer)
      if (device === undefined) {
        // A computer that was disconnected still has its works here, by name.
        const known = Object.values(works()).find(work => work.remote !== undefined && work.from !== undefined && fold(work.remote.deviceName) === fold(computer))
        if (known === undefined) refuse(`No connected computer named "${computer}".`)
        device = { id: known.remote.device, name: known.remote.deviceName }
      }
    }
    const open = Object.entries(works()).filter(([, work]) => work.remote !== undefined && work.from !== undefined
      && (all || work.remote.device === device.id)
      && (bot === undefined || bot === '' || fold(work.remote.bot) === fold(bot)))
    const where = all ? 'other computers' : `${device.name}${bot ? ` (${bot})` : ''}`
    if (open.length === 0) return `Nothing handed to ${where} is open.`
    const dropped = []
    const kept = []
    const stopped = new Set()
    const later = []
    for (const [id, work] of open) {
      let result
      if (work.remote.pairing !== undefined) {
        // Still waiting for that computer to connect: nothing is there to withdraw.
        settle(id, work, 'cancelled')
        result = {}
      } else {
        try {
          result = await remote.withdraw(work.remote.device, { id, stop, reason })
        } catch (error) {
          result = { error: String(error?.message ?? error) }
        }
      }
      if (result?.kept === true) {
        kept.push(work.remote.label)
        continue
      }
      // Withdrawn here whatever happens there: a late answer for it is dropped.
      rt.qiaoWithdraw?.(id)
      rt.dropWork(id)
      dropped.push(work.remote.label)
      for (const name of result?.stopped ?? []) stopped.add(`${name} on ${work.remote.deviceName}`)
      if (result?.queued === true) later.push(work.remote.deviceName)
    }
    for (const device of new Set(open.map(([, work]) => work.remote.device))) {
      if (pendingOn(device).length === 0 && askedNow.delete(device)) void Promise.resolve(remote.cancelPair?.(device)).catch(() => {})
    }
    rt.qiaoLive?.()
    const lines = []
    if (dropped.length > 0) lines.push(`Withdrew the work handed to ${dropped.join(', ')}; no answer comes for it.`)
    if (stopped.size > 0) lines.push(`Stopped what ${[...stopped].join(', ')} ${stopped.size === 1 ? 'was' : 'were'} doing for it.`)
    if (later.length > 0) lines.push(`${[...new Set(later)].join(', ')} ${later.length === 1 ? 'is' : 'are'} offline: ${later.length === 1 ? 'it hears' : 'they hear'} of it when back.`)
    if (kept.length > 0) lines.push(`Still running there now: ${kept.join(', ')}; its answer will still come. Use drop_queued with computer and stop to end that too.`)
    return lines.join(' ')
  }
  // A work handed there that is withdrawn with the work it was for (drop_queued's own walk).
  function withdrawRemoteWork(id, stop) {
    const work = works()[id]
    const remote = bridge()
    if (work?.remote === undefined) return
    if (work.remote.pairing !== undefined) {
      settle(id, work, 'cancelled')
      const device = work.remote.device
      // drop_queued drops the work after this; the request goes once nothing else waits on it.
      if (pendingOn(device).every(([other]) => other === id) && askedNow.delete(device)) void Promise.resolve(remote?.cancelPair?.(device)).catch(() => {})
      return
    }
    if (typeof remote?.withdraw !== 'function') return
    void Promise.resolve(remote.withdraw(work.remote.device, { id, stop })).catch(() => {})
  }

  // ── Doing the work (B) ──────────────────────────────────────────────────────

  // A request from a Bot on another computer: a work with no Bot here to answer to.
  async function onDelegate({ id, to, message, from, files }, fromDevice, fromName) {
    // As the Bot page's first read does: the team may never have been opened on this
    // computer, and then there is no Bot to take the work until it is set up.
    await rt.refresh?.()
    await rt.load()
    if (rt.readOnly?.() === undefined) await rt.bootstrap?.()
    if (rt.readOnly?.() !== undefined) return { ok: false, error: `the Bot team on that computer is open in another window there, so it cannot take work now` }
    const wanted = String(to ?? '').trim()
    const target = (wanted === '' ? undefined : rt.findBot(wanted)) ?? (wanted === '' ? rt.botOf(state.mainBotIds?.[0]) : undefined)
    if (target === undefined) return { ok: false, error: `no Bot named ${wanted} there. Its Bots: ${Object.values(state.bots).map(bot => bot.name).join(', ')}` }
    const text = String(message ?? '').trim()
    if (text === '') return { ok: false, error: 'the message is empty' }
    const exchangeId = randomUUID()
    const label = `${String(fromName || 'another computer')} · ${String(from || 'a Bot')}`
    rt.openWork(exchangeId, { to: target.id })
    works()[exchangeId].remote = { device: fromDevice, deviceName: String(fromName ?? ''), id: String(id), label }
    save()
    const list = (Array.isArray(files) ? files : []).slice(0, ANSWER_FILES_MAX)
      .filter(file => typeof file?.token === 'string' && file.token !== '')
      .map(file => ({ token: file.token, name: basename(String(file?.name ?? '')).slice(0, 200) || 'file', size: Number(file?.size) || 0 }))
    if (list.length === 0) {
      const long = await rt.attachLong(text, `Message from ${label}.txt`)
      if (long === undefined) {
        rt.dropWork(exchangeId)
        return { ok: false, error: `the message is too long to send (${text.length} characters)` }
      }
      try {
        await rt.deliver({ toId: target.id, text: long.text, files: long.files, length: long.length, role: 'request', steer: true, exchangeId, remoteLabel: label })
      } catch (error) {
        // Not to be sent again after a restart (src/host/resume.js keeps what rt.deliver began).
        rt.forgetDelivery?.(exchangeId)
        rt.dropWork(exchangeId)
        return { ok: false, error: String(error?.message ?? error) }
      }
      return { ok: true, name: target.name, status: rt.statusOf?.(target.id) ?? 'idle' }
    }
    // With files: taken now (the asking computer waits only for the receipt), the files are
    // fetched from it, then the request reaches the Bot with them attached.
    // Kept with the work, so a restart while the files come starts the fetch again.
    works()[exchangeId].remote.incoming = { text, files: list }
    await rt.save()
    const status = rt.statusOf?.(target.id) ?? 'idle'
    void deliverWithFiles(exchangeId)
    // `files`: the asking computer sees the files were taken (an older Qiao there would drop them).
    return { ok: true, name: target.name, status, files: list.length }
  }

  // exchangeId → the fetch of its files, which a withdraw aborts.
  const fetchingIn = new Map()
  async function deliverWithFiles(exchangeId) {
    const work = works()[exchangeId]
    const incoming = work?.remote?.incoming
    if (incoming === undefined || work.to === undefined || fetchingIn.has(exchangeId)) return
    const controller = new AbortController()
    fetchingIn.set(exchangeId, controller)
    const { device: fromDevice, id: askId, label } = work.remote
    const target = rt.botOf(work.to) ?? { id: work.to, name: 'the Bot' }
    const text = incoming.text
    try {
      const { refs, got, failed } = await bringFiles(fromDevice, incoming.files, controller.signal)
      const lines = [text]
      if (got.length > 0) lines.push('', `[Files sent with this request: ${got.join(', ')}. They are attached below and saved on this computer.]`)
      if (failed.length > 0) lines.push('', `[Not brought over: ${failed.join('; ')}. Say so in your answer if you need ${failed.length === 1 ? 'it' : 'them'}.]`)
      const body = lines.join('\n')
      const long = await rt.attachLong(body, `Message from ${label}.txt`)
      if (long === undefined) throw new Error(`the message is too long to send (${body.length} characters)`)
      // Withdrawn while the files came: nothing goes on.
      if (works()[exchangeId]?.remote?.incoming === undefined) return
      // Noted before it goes: rt.deliver records it to send again after a restart (src/host/resume.js
      // `queued`), so a start that also found `incoming` here would hand it over twice.
      delete works()[exchangeId].remote.incoming
      await rt.save()
      await rt.deliver({
        toId: target.id, text: long.text, files: [...(long.files ?? []), ...refs], length: long.length, role: 'request', steer: true, exchangeId, remoteLabel: label,
        // Withdrawn in the last awaits before it reaches the Bot: not sent (the catch stays quiet, the work is gone).
        beforeSend: () => { if (works()[exchangeId] === undefined) throw new Error('withdrawn') },
      })
    } catch (error) {
      // Withdrawn, or told "[Not delivered]" below: not to be sent again after a restart.
      rt.forgetDelivery?.(exchangeId)
      if (works()[exchangeId] === undefined) return
      rt.warn('ds-bot: request %s from %s not delivered: %s', exchangeId, label, error)
      rt.dropWork(exchangeId)
      await rt.save().catch(() => {})
      // The asking Bot hears it instead of waiting for nothing.
      void Promise.resolve(bridge()?.answer?.(fromDevice, { id: askId, text: `[Not delivered to ${target.name}: ${error?.message ?? error}]`, from: target.name })).catch(() => {})
    } finally {
      fetchingIn.delete(exchangeId)
    }
  }

  // The computer that asked withdraws its work. Without stop, a turn doing it now goes on
  // (and its answer still goes back), as drop_queued keeps the running task here.
  async function onWithdraw({ id, stop = false, reason = '' }, fromDevice) {
    await rt.load()
    const entry = Object.entries(works()).find(([, work]) => work.remote?.id === String(id) && work.remote.device === fromDevice && work.from === undefined)
    if (entry === undefined) return { ok: true, found: false }
    const [workId, work] = entry
    // Its files still coming: the fetch stops (nothing reached the Bot yet).
    if (work.remote?.incoming !== undefined) fetchingIn.get(workId)?.abort()
    const sessions = [rt.chatOf(work.to), ...(rt.groupSessionsOf?.(work.to) ?? [])]
    const running = sessions.some(sessionId => rt.live.get(sessionId)?.turn !== undefined && rt.workOf(rt.live.get(sessionId)?.info) === workId)
    if (running && stop !== true) return { ok: true, found: true, kept: true }
    const result = await rt.qiaoDropWorkTree?.(workId, { stop: stop === true, reason: String(reason ?? '') })
    return { ok: true, found: true, stopped: result?.stopped ?? [] }
  }

  // turns.js answerSender: an answer to work from another computer goes back there, with
  // the files the work handed over (presented, or deliverables written for it).
  rt.qiaoRemoteAnswer = (sessionId, source, text) => {
    const work = works()[source?.exchangeId]
    if (work?.remote === undefined || work.from !== undefined) return false
    const name = rt.botOf(rt.selfOf(sessionId))?.name ?? 'The other Bot'
    const key = originKey(work.remote)
    const paths = [...new Set([...(presentedFor.get(key) ?? []), ...(rt.qiaoWorkFiles?.(source.exchangeId) ?? [])])]
    presentedFor.delete(key)
    rt.closeWork(source.exchangeId, name, text)
    const remote = bridge()
    if (typeof remote?.answer !== 'function') {
      rt.warn('ds-bot: answer for %s dropped: not connected', work.remote.deviceName)
      return true
    }
    void answerFiles(work.remote.device, paths)
      .then(files => remote.answer(work.remote.device, { id: work.remote.id, text, from: name, ...(files.length > 0 ? { files } : {}) }))
      .catch(error => rt.warn('ds-bot: answer for %s not sent: %s', work.remote.deviceName, error))
    return true
  }

  // Files presented while working on work from another computer, by that work.
  const originKey = origin => `${origin.device}:${origin.id}`
  const presentedFor = new Map()
  // Called from the session/event listener below.
  function notePresented(sessionId, event) {
    const origin = originOf(sessionId)
    if (origin === undefined) return
    const key = originKey(origin)
    const paths = presentedFor.get(key) ?? new Set()
    for (const file of Array.isArray(event.data?.files) ? event.data.files : []) if (typeof file?.path === 'string' && file.path !== '') paths.add(file.path)
    presentedFor.set(key, paths)
  }

  // One-time tokens for the files of an answer: only the computer it went to fetches them,
  // for as long as the answer may wait to be sent.
  const answerTokens = () => (state.qiaoAnswerFiles ??= {})
  async function answerFiles(device, paths) {
    const tokens = answerTokens()
    for (const [token, entry] of Object.entries(tokens)) if (Date.now() - entry.at > ANSWER_FILES_KEPT_MS) delete tokens[token]
    const files = []
    for (const path of paths) {
      if (files.length >= ANSWER_FILES_MAX) break
      const info = await stat(path).catch(() => undefined)
      if (info === undefined || !info.isFile()) continue
      const token = randomUUID()
      tokens[token] = { device, path, at: Date.now() }
      files.push({ token, name: basename(path), size: info.size })
    }
    if (files.length > 0) await rt.save()
    return files
  }
  async function serveAnswerFile(request) {
    const url = new URL(request.url)
    const entry = answerTokens()[url.searchParams.get('token') ?? '']
    const missing = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    // dsh-qiao-remote fills `device` with the computer that asks.
    if (entry === undefined || entry.device !== url.searchParams.get('device') || Date.now() - entry.at > ANSWER_FILES_KEPT_MS) return missing()
    const info = await stat(entry.path).catch(() => undefined)
    if (info === undefined || !info.isFile()) return missing()
    const body = Readable.toWeb(createReadStream(entry.path, { signal: request.signal }))
    return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(info.size), 'content-disposition': dispositionOf(basename(entry.path)), 'cache-control': 'no-store' } })
  }

  // The work from another computer a Session is doing now, if any: its own, or what it
  // was handed on for.
  function remoteOrigin(sessionId) {
    const seen = new Set()
    for (let id = rt.workOf(rt.live.get(sessionId)?.info); id !== undefined && !seen.has(id); id = works()[id]?.parent) {
      seen.add(id)
      const work = works()[id]
      if (work === undefined) return undefined
      if (work.remote !== undefined && work.from === undefined) return work.remote
    }
    return undefined
  }

  // The work from another computer each Session last worked on, from the turn that ran
  // it: a card ends the turn, so by the time the card is seen the turn is gone.
  const origins = new Map()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    // Files handed over for work from another computer go back with its answer.
    if (event?.type === 'deliverables/presented') notePresented(id, event)
    if (rt.live.get(id)?.turn === undefined) return
    const origin = remoteOrigin(id)
    if (origin !== undefined) origins.set(id, origin)
    else origins.delete(id)
  })
  const originOf = sessionId => remoteOrigin(sessionId) ?? origins.get(sessionId)

  // Question and key cards here for work from another computer go there while they wait.
  const cardsSent = new Map()
  function syncCards() {
    const remote = bridge()
    if (typeof remote?.card !== 'function') return
    const open = new Map()
    const offer = (key, sessionId, payload) => {
      const origin = originOf(sessionId)
      if (origin === undefined) return
      open.set(key, origin.device)
      if (cardsSent.has(key)) return
      cardsSent.set(key, { device: origin.device, kind: payload.kind, id: payload.id })
      void Promise.resolve(remote.card(origin.device, { ...payload, workId: origin.id })).catch(() => {})
    }
    for (const [sessionId, question] of Object.entries(state.questions ?? {})) {
      // A browser hand-off needs this computer's browser; it stays here.
      if (question?.handoff !== undefined || typeof question?.id !== 'string') continue
      const botId = rt.chatOwners.get(sessionId)
      if (botId === undefined) continue
      const { callId: _callId, ...shown } = question
      offer(`question:${question.id}`, sessionId, { kind: 'question', id: question.id, botId, botName: rt.botOf(botId)?.name ?? '', question: shown })
    }
    for (const [botId, list] of Object.entries(state.secretRequests ?? {})) {
      for (const request of Array.isArray(list) ? list : []) {
        if (request?.status !== 'pending' || typeof request.id !== 'string') continue
        offer(`secret:${request.id}`, rt.chatOf(botId), { kind: 'secret', id: request.id, botId, botName: rt.botOf(botId)?.name ?? '', request })
      }
    }
    for (const [key, sent] of cardsSent) {
      if (open.has(key)) continue
      cardsSent.delete(key)
      void Promise.resolve(remote.cardGone(sent.device, { kind: sent.kind, id: sent.id })).catch(() => {})
    }
  }

  // Approvals here for work from another computer go there while they wait.
  const sent = new Map()
  function syncApprovals() {
    const remote = bridge()
    if (typeof remote?.approval !== 'function') return
    const open = new Set()
    for (const entry of baseView()) {
      if (entry.answerable === false) continue
      open.add(entry.id)
      if (sent.has(entry.id)) continue
      const origin = remoteOrigin(entry.sessionId)
      if (origin === undefined) continue
      sent.set(entry.id, origin.device)
      void Promise.resolve(remote.approval(origin.device, {
        id: entry.id,
        workId: origin.id,
        bot: rt.botOf(entry.botId)?.name ?? '',
        tool: entry.tool,
        reason: entry.reason,
        ...(entry.display ? { display: entry.display } : {}),
        detail: entry.detail,
        at: entry.at,
      })).catch(() => {})
    }
    for (const [id, device] of sent) {
      if (open.has(id)) continue
      sent.delete(id)
      void Promise.resolve(remote.approvalGone(device, { id })).catch(() => {})
    }
  }
  function onAnswerApproval({ id, choice }, fromDevice) {
    if (sent.get(String(id ?? '')) !== fromDevice) return { ok: false, error: 'This approval is no longer open' }
    try {
      baseAnswer(id, choice)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  ctx.effect(() => {
    const timer = setInterval(() => {
      syncApprovals()
      syncCards()
    }, APPROVAL_POLL_MS)
    timer.unref?.()
    const pairTimer = setInterval(() => void sweepPairing().catch(() => {}), PAIR_SWEEP_MS)
    pairTimer.unref?.()
    const mark = (globalThis[MARK] ??= {})
    const handlers = {
      delegate: onDelegate,
      answer: onAnswer,
      approval: onApproval,
      approvalGone: onApprovalGone,
      answerApproval: onAnswerApproval,
      card: onCard,
      cardGone: onCardGone,
      withdraw: onWithdraw,
    }
    Object.assign(mark, handlers)
    const unpublish = publishRoutes({ [ANSWER_FILE_ROUTE]: serveAnswerFile })
    // Answers taken before a restart whose files were still coming.
    void rt.load().then(() => {
      for (const [id, work] of Object.entries(works())) if (work.remote?.answer !== undefined && work.from !== undefined) void finishAnswer(id)
      // Requests from another computer whose files were still coming: only by the host that
      // writes the team (a reading one would deliver them a second time), once it does.
      const resumeIncoming = () => { for (const [id, work] of Object.entries(works())) if (work.remote?.incoming !== undefined && work.from === undefined) void deliverWithFiles(id) }
      if (rt.heldElsewhere?.() === true && rt.whenWritable !== undefined) rt.whenWritable(resumeIncoming)
      else if (rt.readOnly?.() === undefined) resumeIncoming()
    }).catch(() => {})
    void rt.load().then(() => sweepPairing()).catch(() => {})
    return () => {
      clearInterval(timer)
      clearInterval(pairTimer)
      watching?.()
      watching = null
      unpublish()
      for (const [key, value] of Object.entries(handlers)) if (mark[key] === value) delete mark[key]
    }
  }, 'qiao: remote work')

  Object.assign(rt, {
    qiaoRemoteOrigin: remoteOrigin,
    qiaoSyncApprovals: syncApprovals,
    qiaoSyncCards: syncCards,
    qiaoWithdrawRemote: withdrawRemote,
    qiaoWithdrawRemoteWork: withdrawRemoteWork,
    // The cards the Bot page draws on the asking Bot's chat (channel.js live()).
    qiaoRemoteCards: () => [...remoteCards.values()],
    // Hand-offs that waited for a connection, waiting or how they ended (channel.js live()).
    qiaoHandoffs: handoffsView,
    qiaoCancelHandoff: cancelHandoff,
    qiaoSweepPairing: sweepPairing,
  })
}
