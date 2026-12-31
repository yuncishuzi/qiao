/**
 * dsh 插件：Qiao 的日志出口。
 *
 * `dsh web` 不给 dsh 的 logger（cordis）装任何输出，插件 `ctx.logger.warn(...)` 写的东西只在内存里，Qiao 外壳收不到，
 * qiao.log 里也就没有（12-14 才发现 qiao-kb 的告警一直没进过 qiao.log）。这里给 logger 挂唯一的出口，把该留底的
 * 告警和错误写成 `[qiao-log] …` 一行到 stderr，外壳只认这个前缀记进 qiao.log（lib/forward.js 说明收哪些）。
 *
 * 其他插件不用自己转：用 dsh 的 `ctx.logger` 以 warn / error 写，logger 名字（插件导出的 name）以 `qiao-` 开头就行。
 * 不是 Qiao 写的代码（qiao-im 的 `console.warn('[dsh-im] …')`）由外壳另认。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { forwardLogs } from "./lib/forward.js";

export const name = "qiao-log";

export function apply(ctx) {
  forwardLogs(ctx.logger);
}
