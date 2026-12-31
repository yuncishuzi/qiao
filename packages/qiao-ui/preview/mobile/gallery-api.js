/*
 * 移动端预览的演示注册：
 *   qiaoMobileDemo({ id, group, title, desc, render(ctx) })
 * group: "导航" | "列表" | "展示" | "表单" | "反馈" | "聊天" | "基础"
 * render(ctx) 返回手机框里的内容（外面已经包好 MobileRoot、状态栏和安全区）。
 * ctx = { m, ui, h, React, Page, phoneId }
 *   Page({ title, children, padded }) 是预览自带的简单页面骨架（顶部安全区 + 标题 + 可滚动内容），
 *   不依赖导航组件；想演示导航栏的就别用它，直接自己排。
 *   phoneId 可传给需要「只在这个手机框里显示」的东西（比如 toast 的 scope）。
 */
(function (root) {
	const list = (root.__QUM_DEMOS__ = root.__QUM_DEMOS__ || []);
	root.qiaoMobileDemo = function (demo) {
		list.push(demo);
	};
})(globalThis);
