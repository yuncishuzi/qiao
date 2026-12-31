package app

import _ "embed"

// browserScrollbarJS thins the classic scrollbars of pages in a Browser tab
// (macOS: a WKUserScript of every view; Windows: added to every view at
// creation).
//
//go:embed browser_scrollbar.js
var browserScrollbarJS string
