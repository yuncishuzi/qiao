// Thin scrollbars for pages in a Browser tab, injected at document start in
// every frame (browser_scrollbar.go). Only where the scrollbar takes room
// (classic scrollbars: Windows, or macOS with "always show" or a mouse);
// macOS overlay scrollbars are thin already and stay as they are. The rule
// goes in first, so a page's own scrollbar styles come later and win.
(() => {
	const css = "::-webkit-scrollbar{width:8px;height:8px}" +
		"::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}" +
		"::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:8px;background:rgba(128,128,128,.45) padding-box}" +
		"::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,.7) padding-box}" +
		"::-webkit-scrollbar-button{display:none}";
	const apply = (root) => {
		const probe = document.createElement("div");
		probe.style.cssText = "position:absolute;top:-200px;left:-200px;width:100px;height:100px;overflow:scroll;visibility:hidden";
		root.appendChild(probe);
		const room = probe.offsetWidth - probe.clientWidth;
		probe.remove();
		if (room <= 0) return;
		const style = document.createElement("style");
		style.setAttribute("data-qiao-scrollbar", "");
		style.textContent = css;
		(document.head ?? root).prepend(style);
	};
	if (document.documentElement !== null) {
		apply(document.documentElement);
		return;
	}
	const watch = new MutationObserver(() => {
		if (document.documentElement === null) return;
		watch.disconnect();
		apply(document.documentElement);
	});
	watch.observe(document, { childList: true });
})();
