// Qiao's web half of deep-view: the view cards (show_view) that Qiao's Bot pages
// draw. scripts/qiao-bot/build/deep-view.mjs bundles this with deep-view/react into
// internal/app/plugins/dsh-qiao-deep-view/client.js, a dsh client module Qiao ships as the plugin
// dsh-qiao-deep-view. React comes from the page (the module loader's require).
//
// dsh-qiao-bot (the Bot pages, in the Qiao repository) declares the slot
// `qiao.bot.view` on its main panel and renders it with
//   { ui: { t, Markdown }, card: { title, view, onSubmit, onDismiss, busy, raised, settled, answer } }
// where `card` is deep-view's WidgetCard props and `ui` its ViewUi context. The
// cards keep deep-view's own styles; their --dv-* tokens already read the
// shell's --dsw-* ones, so they follow Qiao's light and dark themes.
import { createElement as h } from 'react'
import { DEEP_VIEW_CSS, ViewUi, WidgetCard } from 'deep-view/react'

export const SLOT = 'qiao.bot.view'

// Inside Qiao's chat bubbles a card spans the bubble column, not the shell's
// conversation width.
const QIAO_CSS = '.qbt-view .dv-view{margin:0;width:100%;max-width:100%}.qbt-view .dv-q{margin:0;max-width:100%}.qbt-view .dv-seg.dv-view-seg{flex-wrap:wrap}.qbt-view .dv-seg.dv-view-seg button{max-width:100%;overflow:hidden;text-overflow:ellipsis}'

function installCss() {
  if (typeof document === 'undefined' || document.querySelector('style[data-plugin-css="dsh-qiao-deep-view"]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-qiao-deep-view'
  tag.dataset.pluginCss = 'dsh-qiao-deep-view'
  tag.textContent = DEEP_VIEW_CSS + QIAO_CSS
  document.head.appendChild(tag)
}

export function QiaoView({ ui, card }) {
  return h('div', { className: 'qbt-view' }, h(ViewUi.Provider, { value: ui }, h(WidgetCard, card)))
}

export const inject = ['slots']

export function apply(ctx) {
  installCss()
  ctx.slots.inject(SLOT, () => ctx.slots.register({ name: SLOT }, QiaoView))
}
