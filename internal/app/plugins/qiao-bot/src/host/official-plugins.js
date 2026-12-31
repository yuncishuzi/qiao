// Qiao's `official-plugins` skill: dsh's own (dsh-plugin-recommendations, since
// 0.3.0) without dsh's official connectors.
//
// dsh's skill lists the shipped optional plugins and the official connectors
// (dsh-feishu, dsh-wecom, dsh-dingtalk, dsh-tencent-meeting, dsh-notion,
// dsh-tencent-docs, dsh-linear), and its catalog entry tells the model to load
// it whenever "a task needs Feishu, WeCom, …". The model then ends its answer
// with an `enable_official_plugin` card that downloads and enables dsh's
// connector, next to Qiao's own connectors (dsh-qiao-connectors, the
// extensions page) for the same apps. The user decided 12-14 that dsh's
// connectors stay hidden, the plugin cards stay.
//
// The skill registry keeps one skill per name, the lowest rank first, so this
// provider (rank 590) stands in for dsh's (BUNDLED_SKILL_RANK 600), the way
// qiao-bot's `office` stands in for dsh's. Same policy file and catalog entry
// shape; the connector paragraph, the connector apps in the description and
// the connector entries (plus the Connectors tab bundle) are left out. The
// cards themselves are dsh's: plugin-recommendations still registers the
// `enable_official_plugin` kind and handles the click.
//
// The texts below are dsh 0.3.0-rc.1's (lib/types/skill.js): check them when
// upgrading. On a runtime without dsh-plugin-recommendations (0.2.2) nothing
// is registered.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dshImport, dshResolve } from '../dsh/load.js'

export const SKILL = 'official-plugins'
const PROVIDER = 'qiao-official-plugins'
export const RANK = 590
const CONNECTORS_TAB = '@deepseek-ai/dsh-client-ui-connectors'

// dsh's DESCRIPTION_OPENING + DESCRIPTION_CLOSING, without the "; or a task
// needs <apps>" clause between them.
export const DESCRIPTION = 'Check DSH’s plugins when the user asks how to do something in this app, whether it can, or says a capability is missing or should change: input, thinking or title display, session search, terminals, worktrees, desktop control, automation, access, approvals, badges or signatures, plugin sources. Not a request to develop DSH, even in its repo: load before reading files. Not for other tasks or quoted wishes.'

/** The policy file without its `## Connectors` section. */
export function withoutConnectors(policy) {
  return policy.replace(/\n## Connectors\n[\s\S]*?(?=\n## |$)/u, '\n')
}

function usable(bundle) {
  return bundle.availability !== 'missing' && bundle.readOnlyReason === undefined && bundle.error === undefined
}

/** dsh's `eligible`, minus the connectors (catalog ones and the tab). */
export function eligible(bundle, { hidden, connectors }) {
  return bundle.official && bundle.optional && !hidden.has(bundle.name) && usable(bundle) &&
    bundle.name !== CONNECTORS_TAB && !connectors.has(bundle.name)
}

/** dsh-plugin-manager/catalog's bundleCatalogEntry, injected so tests need no runtime. */
export function catalogContent(policy, bundles, { hidden, connectors, entry }) {
  const catalog = JSON.stringify(bundles.filter(bundle => eligible(bundle, { hidden, connectors })).map(entry))
  return `${withoutConnectors(policy)}\n## Official plugins\n\n${catalog}`
}

async function loadDsh() {
  try {
    const policyPath = fileURLToPath(new URL('../skills/official-plugins.md', dshResolve('@deepseek-ai/dsh-plugin-recommendations')))
    const [bundles, catalog] = await Promise.all([
      dshImport('@deepseek-ai/dsh-official-bundles'),
      dshImport('@deepseek-ai/dsh-plugin-manager/catalog'),
    ])
    if (!(bundles.HIDDEN_BUNDLES instanceof Set) || !Array.isArray(bundles.CONNECTOR_BUNDLES) || typeof catalog.bundleCatalogEntry !== 'function') return undefined
    return { policyPath, hidden: bundles.HIDDEN_BUNDLES, connectors: new Set(bundles.CONNECTOR_BUNDLES), entry: catalog.bundleCatalogEntry }
  } catch {
    return undefined
  }
}

/**
 * The skill provider. `dsh` is loadDsh()'s promise (undefined: not this
 * runtime, list nothing); `cardsOn()` mirrors dsh's: the skill is listed only
 * while action cards are on.
 */
export function officialPluginsProvider({ dsh, pluginManager, cardsOn = () => true }) {
  const candidate = {
    name: SKILL,
    description: DESCRIPTION,
    invocation: { modelInvocable: true, userInvocable: false },
    provider: PROVIDER,
    source: 'bundled',
    rank: RANK,
    locator: null,
  }
  return {
    name: PROVIDER,
    list: async () => (await dsh) !== undefined && cardsOn() ? [candidate] : [],
    async get(listed, { signal } = {}) {
      const loaded = await dsh
      const policy = await readFile(loaded.policyPath, { encoding: 'utf8', signal })
      const bundles = await pluginManager.listBundles()
      signal?.throwIfAborted()
      const { rank: _rank, locator: _locator, ...entry } = listed
      return { ...entry, content: catalogContent(policy, bundles, loaded) }
    },
  }
}

export function install(rt) {
  let dsh
  rt.ctx.inject?.({ skills: null, pluginManager: null }, ctx => {
    dsh ??= loadDsh()
    const cardsOn = () => ctx.get?.('actionCards')?.config?.enabled?.get?.() !== false
    ctx.skills.registerProvider(control => {
      // dsh's copy re-lists when cards are switched on or off; follow it.
      const stop = ctx.on?.('loader/volatile-update', () => control.invalidate?.())
      control.signal?.addEventListener?.('abort', () => stop?.())
      return officialPluginsProvider({ dsh, pluginManager: ctx.pluginManager, cardsOn })
    })
  })
}
