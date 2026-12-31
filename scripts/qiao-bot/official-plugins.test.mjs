// Qiao's official-plugins skill (qiao-bot/src/host/official-plugins.js): dsh's,
// without dsh's official connectors. Run against the runtime in QIAO_DSH_PACKAGE
// (or the one the current node belongs to); the last test needs 0.3.0.
//
//   vendor/dsh/node --test scripts/qiao-bot/official-plugins.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DESCRIPTION, RANK, SKILL, catalogContent, officialPluginsProvider, withoutConnectors } from '../../internal/app/plugins/qiao-bot/src/host/official-plugins.js'
import { dshImport, dshResolve } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'

const POLICY = '# Official plugins\n\nIntro.\n\n## When to offer\n\nA.\n\n## Connectors\n\nOffer dsh-feishu.\n\nMore.\n\n## One card per turn\n\nB.\n'
const ON = { name: '@deepseek-ai/dsh-experimental-terminal-bundle', official: true, optional: true, enabled: false, availability: 'installed', meta: { title: { en: 'Terminal' }, description: { en: 'A terminal' } } }
const dsh = {
  hidden: new Set(['@deepseek-ai/dsh-cua-mcp']),
  connectors: new Set(['@deepseek-ai/dsh-feishu']),
  entry: b => ({ name: b.name, title: b.meta?.title?.en ?? b.name, description: b.meta?.description?.en ?? '', enabled: b.enabled }),
}

test('withoutConnectors drops only the Connectors section', () => {
  const out = withoutConnectors(POLICY)
  assert.ok(!out.includes('Connectors') && !out.includes('dsh-feishu'))
  assert.ok(out.includes('## When to offer') && out.includes('## One card per turn\n\nB.'))
  assert.equal(withoutConnectors('# x\n\n## Connectors\n\nlast'), '# x\n\n')
})

test('the catalog keeps optional plugins and leaves out connectors, the Connectors tab and hidden bundles', () => {
  const bundles = [
    ON,
    { ...ON, name: '@deepseek-ai/dsh-feishu', availability: 'missing' },
    { ...ON, name: '@deepseek-ai/dsh-feishu', availability: 'installed' },
    { ...ON, name: '@deepseek-ai/dsh-client-ui-connectors' },
    { ...ON, name: '@deepseek-ai/dsh-cua-mcp' },
    { ...ON, name: 'someone-else', official: false },
    { ...ON, name: '@deepseek-ai/broken', error: { code: 'x' } },
  ]
  const content = catalogContent(POLICY, bundles, dsh)
  const catalog = JSON.parse(content.split('## Official plugins\n\n')[1])
  assert.deepEqual(catalog.map(e => e.name), [ON.name])
  assert.ok(!content.includes('## Connectors'))
})

test('the provider lists one skill ranked ahead of dsh’s, only while cards are on and the runtime has it', async () => {
  let on = true
  const provider = officialPluginsProvider({ dsh: Promise.resolve({ ...dsh, policyPath: '/nope' }), pluginManager: {}, cardsOn: () => on })
  const [listed] = await provider.list()
  assert.equal(listed.name, SKILL)
  assert.equal(listed.description, DESCRIPTION)
  assert.ok(listed.rank < 600)
  assert.equal(listed.rank, RANK)
  on = false
  assert.deepEqual(await provider.list(), [])
  const none = officialPluginsProvider({ dsh: Promise.resolve(undefined), pluginManager: {} })
  assert.deepEqual(await none.list(), [])
})

test('against dsh 0.3.0: same texts as dsh’s skill apart from the connectors', async (t) => {
  let main
  try {
    main = dshResolve('@deepseek-ai/dsh-plugin-recommendations')
  } catch {
    t.skip('no dsh-plugin-recommendations in this runtime')
    return
  }
  const source = readFileSync(fileURLToPath(main), 'utf8')
  const opening = /const DESCRIPTION_OPENING = "([^"]*)"/.exec(source)?.[1]
  const closing = /const DESCRIPTION_CLOSING = "([^"]*)"/.exec(source)?.[1]
  assert.equal(DESCRIPTION, `${opening}${closing}`, 'dsh changed the catalog entry: update DESCRIPTION')
  const { BUNDLED_SKILL_RANK } = await dshImport('@deepseek-ai/dsh-skill')
  assert.ok(RANK < BUNDLED_SKILL_RANK)
  const { bundleCatalogEntry } = await dshImport('@deepseek-ai/dsh-plugin-manager/catalog')
  assert.equal(typeof bundleCatalogEntry, 'function')
  const { CONNECTOR_BUNDLES, HIDDEN_BUNDLES } = await dshImport('@deepseek-ai/dsh-official-bundles')
  assert.ok(Array.isArray(CONNECTOR_BUNDLES) && HIDDEN_BUNDLES instanceof Set)
  const policy = readFileSync(fileURLToPath(new URL('../skills/official-plugins.md', main)), 'utf8')
  const trimmed = withoutConnectors(policy)
  assert.ok(policy.includes('\n## Connectors\n') && !trimmed.includes('## Connectors') && trimmed.includes('## One card per turn'))
  assert.ok(!/installed: false|Connect account/.test(trimmed), 'connector wording left outside the Connectors section')
  // The card source plugin-recommendations reads is still there.
  assert.match(source, /registerOfficialPluginsSkill/)
})
