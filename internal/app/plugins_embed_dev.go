//go:build !production

package app

import "embed"

// Dev builds embed every plugin, the dev-only ones included (devPluginNames).
//
//go:embed all:plugins
var plugins embed.FS

const devPluginsEmbedded = true
