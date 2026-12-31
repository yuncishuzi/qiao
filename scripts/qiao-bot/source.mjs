// The plugin's own source, all of it, for tests that check what a rule or a string says
// wherever it lives (they used to read the one-file bundle the fork built).
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'internal', 'app', 'plugins', 'qiao-bot')

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))

export function pluginSource() {
  return walk(PLUGIN)
    .filter(path => path.endsWith('.js') && !path.includes(`${join(PLUGIN, 'vendor')}`) && path !== join(PLUGIN, 'office.js'))
    .sort()
    .map(path => readFileSync(path, 'utf8'))
    .join('\n')
    // Read as the strings say it, not as the source escapes it.
    .replace(/\\'/g, "'")
}
