//go:build production

package app

import "embed"

// Release builds embed every plugin except devPluginNames (「调试剧本」 and the
// debug menu stay out of the binary, not just switched off). A new plugin
// directory must be added here; TestProductionEmbedListsEveryPlugin fails until
// it is.
//
//go:embed all:plugins/browser-skill
//go:embed all:plugins/dsh-office-skills
//go:embed all:plugins/dsh-qiao-account
//go:embed all:plugins/dsh-qiao-annotate
//go:embed all:plugins/dsh-qiao-backup
//go:embed all:plugins/dsh-qiao-bot
//go:embed all:plugins/dsh-qiao-brand
//go:embed all:plugins/dsh-qiao-browser
//go:embed all:plugins/dsh-qiao-calendar
//go:embed all:plugins/dsh-qiao-chat
//go:embed all:plugins/dsh-qiao-composer
//go:embed all:plugins/dsh-qiao-connectors
//go:embed all:plugins/dsh-qiao-custom-models
//go:embed all:plugins/dsh-qiao-deep-view
//go:embed all:plugins/dsh-qiao-desktop
//go:embed all:plugins/dsh-qiao-doccheck
//go:embed all:plugins/dsh-qiao-experts
//go:embed all:plugins/dsh-qiao-extensions
//go:embed all:plugins/dsh-qiao-guard
//go:embed all:plugins/dsh-qiao-heatmap
//go:embed all:plugins/dsh-qiao-local
//go:embed all:plugins/dsh-qiao-log
//go:embed all:plugins/dsh-qiao-model
//go:embed all:plugins/dsh-qiao-move
//go:embed all:plugins/dsh-qiao-confirm
//go:embed all:plugins/dsh-qiao-search
//go:embed all:plugins/dsh-qiao-sessions
//go:embed all:plugins/dsh-qiao-settings
//go:embed all:plugins/dsh-qiao-skills
//go:embed all:plugins/dsh-qiao-suggest
//go:embed all:plugins/dsh-qiao-theme
//go:embed all:plugins/dsh-qiao-ui
//go:embed all:plugins/dsh-qiao-video
//go:embed all:plugins/dsh-qiao-workbench
//go:embed all:plugins/dsh-qiao-workspaces
//go:embed all:plugins/qiao-bot
//go:embed all:plugins/qiao-im
var plugins embed.FS

const devPluginsEmbedded = false
