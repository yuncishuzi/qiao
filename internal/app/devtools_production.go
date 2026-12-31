//go:build production

package app

// Release builds carry no dev-only dsh plugins (devtools.go).
const devToolsOn = false
