// A new Bot's name and instructions (Bot spec §21.3 part 4). The prompt told the Main Bot
// to pick a personal name at random in the user's language, unlike every Bot on the team,
// and to write instructions in five labeled parts with labels in the user's language. Now
// create_bot can leave the name out and Qiao picks one, and the parts come as fields that
// Qiao writes out (tools.js edits in qiao/host-logic-edits.mjs call rt.qiaoCreateArgs).
// No everyday words (半夏, 白露, 远山, 时雨, 长庚, 林深, 清和 left the pool 2026-11-11): the
// Bot page marks team names in replies with their role tag, and a common word would be marked.
export const ZH_NAMES = ['小满', '阿岚', '陆离', '苏木', '青禾', '南星', '知夏', '栖梧', '映川', '予安', '疏桐', '若溪', '星野', '沐言', '砚秋', '知予', '云舒', '景行', '十一', '屿白', '听澜', '书禾', '照野', '闻笛']
export const EN_NAMES = ['Mia', 'Leo', 'Ivy', 'Noah', 'Ava', 'Finn', 'Zoe', 'Eli', 'Ruby', 'Owen', 'Nora', 'Theo', 'Luna', 'Jude', 'Iris', 'Milo']
export const LABELS = {
  zh: { duty: '职责', when: '什么时候做', steps: '步骤', deliver: '交付', rules: '规则' },
  en: { duty: 'Purpose', when: 'When', steps: 'Steps', deliver: 'Deliver', rules: 'Rules' },
}
const CJK = /[㐀-鿿]/

// zh when the team or the request is written in Chinese.
export const languageOf = (texts) => (texts.some(text => CJK.test(String(text ?? ''))) ? 'zh' : 'en')

export function pickName(taken, language, random = Math.random) {
  const pool = language === 'zh' ? ZH_NAMES : EN_NAMES
  const free = pool.filter(name => !taken.has(name))
  if (free.length > 0) return free[Math.floor(random() * free.length)]
  for (let count = 2; ; count += 1) {
    const name = `${pool[Math.floor(random() * pool.length)]}${count}`
    if (!taken.has(name)) return name
  }
}

export function instructionsFrom(args, language) {
  const labels = LABELS[language] ?? LABELS.en
  const steps = Array.isArray(args.steps) ? args.steps.map(step => String(step ?? '').trim()).filter(Boolean)
    : typeof args.steps === 'string' && args.steps.trim() !== '' ? [args.steps.trim()] : []
  const sep = language === 'zh' ? '：' : ': '
  const parts = []
  const line = (key) => {
    const value = typeof args[key] === 'string' ? args[key].trim() : ''
    if (value !== '') parts.push(`${labels[key]}${sep}${value}`)
  }
  line('duty')
  line('when')
  if (steps.length > 0) parts.push(`${labels.steps}${sep.trim()}\n${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`)
  line('deliver')
  line('rules')
  return parts.join('\n')
}

export function install(rt) {
  const { state } = rt
  // A name the model made up gives way to one from the pool (it drifted to job-like names,
  // 顾析 for the analyst, once the rule left the prompt); a name the user wrote stays.
  rt.qiaoCreateArgs = (args, exec) => {
    const bots = Object.values(state.bots ?? {})
    const language = languageOf([...bots.map(bot => bot.name), args.role, args.duty, args.instructions, args.task])
    const next = { ...args }
    const given = typeof next.name === 'string' ? next.name.trim() : ''
    const said = rt.qiaoUserSaid?.(exec?.agent?.id) ?? ''
    if (given === '' || !said.includes(given)) next.name = pickName(new Set(bots.map(bot => bot.name)), language)
    if (typeof next.instructions !== 'string' || next.instructions.trim() === '') next.instructions = instructionsFrom(next, language)
    for (const key of ['duty', 'when', 'steps', 'deliver', 'rules']) delete next[key]
    return next
  }
}
