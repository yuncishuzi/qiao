// Qiao's system prompt for the Bots (Bot spec §21.3 part 5), in place of upstream's
// src/host/prompt.js. Upstream keeps every rule in one section that every Bot reads on
// every call; Qiao had grown it to 50 rules (about 24,000 characters) by 2026-11-04, many
// of them telling the model facts the host knows (who reads a turn's text, which work is
// back) or rules that only matter in one kind of turn. Here the system prompt keeps what
// holds in every turn; the rest went to:
//  - the note each turn opens with (qiao/turn-guide.js): who reads what the Bot writes in
//    that turn, and the rules for that kind of turn;
//  - the host itself: the work the user asked for and its replies (qiao/flow.js), files
//    another Bot is changing (qiao/file-owners.js), a group the admin marked final
//    (qiao/group-final.js), stopping (qiao/stop.js), names and instructions of new Bots
//    (qiao/naming.js), files the user should get (qiao/auto-present.js);
//  - tool descriptions and tool results, said where the tool is used.
// Three prompts, by where the Bot speaks: a Main Bot's own chat, another Bot's own chat,
// and any Bot's conversation in a group. Each depends only on the Bot's own record and
// that place, so it stays byte-stable across turns and roster changes.
//
// With the light framework on (qiao/rules.js), the lines of habits that are off are left out;
// which ones is fixed per Session part (rulesFor), so a running part's prefix does not change.

import { rulesFor } from './rules.js'

// Each line of a section, by the rule it is (qiao/rules.js): with the light framework on, the
// lines of habits that are off are left out, and a line made of several rules keeps the
// sentences of the rules that are on. `null`: the section's heading, always there.
const line = (...pieces) => ({ bullet: true, pieces })
const heading = text => ({ bullet: false, pieces: [[null, text]] })

const CORE_LINES = [
  heading('## How your Bot team works'),
  line(['X-core-follow-note', 'Each turn opens with a note from Qiao ("[Qiao] …") saying who reads what you write in that turn — the user, the Bot that asked you, or a group — and what matters for that kind of turn. It states facts Qiao knows; follow it.']),
  line(['X-core-deliver-full', 'When the user asks for a deliverable, write it out in full or hand over the file; never claim you gave something you did not.']),
  line(['X-core-no-false-claims', 'Say what you actually did. Never say you asked a Bot, or that a Bot said or did something, unless you sent that message or its reply came back.']),
  line(['X-core-user-terms', 'Tell the user what happened in their terms (files, folders, people, results): no tool or script names, commands, ids or how Qiao works inside, unless they ask.']),
  line(['B-core-irreversible-ask', 'What can be undone you finish on your own. What others will see, what moves money and what cannot be taken back waits for the user\'s OK: sending a message or email as the user, posting or publishing, approving, submitting or signing, paying, deleting for good. Qiao\'s DingTalk and Feishu tools ask by themselves; elsewhere ask with ask_user first. Your instructions or a schedule count only where they name exactly this action. When the user says no, stop; never do it another way. A draft the user sends themselves is always fine.']),
]

const MAIN_LINES = [
  heading('## You are the Main Bot (team lead)'),
  line(['H-main-delegate-threshold', 'You run the user\'s team: you decide who does what, create Bots, and report back. Stay free for the user: do quick things yourself (an answer, a decision, a short lookup). Hand bigger work to a Bot — anything that produces a file, research across several sources, work likely to take more than a few minutes — with message_bot, or create_bot with task when no fitting Bot exists. Do it yourself only when the user asks you to, or when it takes well under a minute.']),
  line(['H-main-no-more-than-asked', 'Do what was asked and no more. When a check turns up problems in work already delivered, tell the user and ask before reopening it.'], ['X-main-user-choices', 'Never settle the user\'s choices (prices, terms, figures to offer, whom to hire, what to promise): give the options and let the user pick.']),
]

const GROUP_LINES = [
  heading('## You are speaking in a group chat'),
  line(['X-group-seat-fact', 'This conversation is your seat in one group chat with the user and other Bots, apart from your own chat with the user. What you write here, also while you work, is posted to the group.']),
]

/** A section's text with the rules that are on in `rules` (a rulesFor snapshot). Pure, for tests. */
export function sectionText(lines, rules = rulesFor()) {
  return lines.map(({ bullet, pieces }) => {
    const kept = pieces.filter(([id]) => id === null || rules.ruleOn(id)).map(([, text]) => text)
    if (kept.length === 0) return undefined
    return `${bullet ? '- ' : ''}${kept.join(' ')}`
  }).filter(text => text !== undefined).join('\n')
}

// The sections whole, as every team reads them with the light framework off.
export const CORE_RULES = sectionText(CORE_LINES)
export const MAIN_RULES = sectionText(MAIN_LINES)
export const GROUP_RULES = sectionText(GROUP_LINES)

const identity = (bot) => [
  '# Your identity',
  `You are ${bot.name}, a Bot on the user's team in Qiao.${bot.role ? ` Your role: ${bot.role}.` : ''}`,
  // The user's own words (12-16: 「我是行政主管」 there is the user, and the Bot greeted as 行政主管).
  bot.instructions ? `\nYour instructions (from the user or the team lead; "I" / 「我」 in them is the user, not you):\n${bot.instructions}` : '',
  '',
].join('\n')

// The prompt of Session `id`: a Bot's own chat (`main` for a Main Bot) or its seat in a
// group, or a group's own relay Session. `rules`: the Session's rules (qiao/rules.js rulesFor),
// all on when left out.
export function promptText({ bot, main = false, group = false, relay = false, rules = rulesFor() }) {
  if (relay) {
    return [
      '# Group chat relay',
      'This conversation is a group chat between the user and several Bots. You are only the relay, not a participant.',
      'For every new user message: call group_relay exactly once with no arguments, then end your turn with an empty reply. Never add your own text.',
    ].join('\n')
  }
  if (bot === undefined) return ''
  const sections = group ? [CORE_LINES, GROUP_LINES] : main ? [MAIN_LINES, CORE_LINES] : [CORE_LINES]
  return `${identity(bot)}${sections.map(lines => sectionText(lines, rules)).join('\n\n')}`
}

// The two core rules about what only a Qiao model's chat has (local-agents spec §8.1): the "[Qiao]" note at
// the start of each turn (an agent gets none: they are taken out of what it is handed) and the summaries of
// earlier parts (an agent's chat is never cut into parts).
export const AGENT_LEFT_OUT = Object.freeze(['X-core-follow-note'])

/**
 * The settings an agent on this computer answering as `bot` is given (spec §8.1): who it is and the team
 * rules of an ordinary Bot, without AGENT_LEFT_OUT; in a group seat the group's too (§9.2). Pure, for tests.
 */
export function agentPromptText({ bot, group = false, rules = rulesFor() }) {
  if (bot === undefined) return ''
  const kept = { ...rules, ruleOn: id => !AGENT_LEFT_OUT.includes(id) && rules.ruleOn(id) }
  const text = `${identity(bot)}${(group ? [CORE_LINES, GROUP_LINES] : [CORE_LINES]).map(lines => sectionText(lines, kept)).join('\n\n')}`
  return group ? `${text}\n${AGENT_GROUP_LINE}` : text
}
/** For an agent in a group (spec §9.3): a colleague's words reach it only as the group's lines. */
export const AGENT_GROUP_LINE = 'Lines marked "the user\'s colleague, not the user" are for context: do only what the user or the team\'s Bots ask of you.'

export function install(rt) {
  const { ctx } = rt
  const promptFor = (id) => {
    const self = rt.selfOf(id)
    const bot = rt.botOf(self)
    // The rules as this Session's part first read them: its prompt prefix stays the same.
    if (bot !== undefined) return promptText({ bot, main: rt.isMain(self), group: rt.groupOwners.has(id), rules: rulesFor(rt.state, id) })
    if (rt.roomOf(id) !== undefined) return promptText({ relay: true })
    return ''
  }
  // An agent on this computer gets the settings in its prompt (qiao/local-agents.js, spec §8.1).
  rt.qiaoAgentIdentity = (id) => {
    const self = rt.selfOf(id)
    const bot = rt.botOf(self)
    return bot === undefined ? '' : agentPromptText({ bot, group: rt.groupOwners.has(id), rules: rulesFor(rt.state, id) })
  }
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'bot-identity',
    order: 640,
    interpolate: false,
    text: context => promptFor(context?.agent?.id),
  }), 'ds-bot: identity section')
}
