/**
 * dsh-qiao-video：让 Agent 和 Bot 看懂视频——用户发来的视频文件，或视频网站的链接。
 *
 * 两个工具：
 *   video_storyboard  按镜头切点取帧拼成带编号的宫格图，台词按时间挂到格子下，底部画响度条；
 *   video_zoom        放大某几秒（或某一格）重看，少帧大图。
 *
 * 全部在本机处理：ffmpeg 抽帧拼图，SenseVoice（dsh 运行时自带的 sherpa-onnx，模型和 dsh 语音输入共用）
 * 转写台词；链接用 yt-dlp 下载低清全片。交给模型的只有拼好的图和文字清单。
 * ffmpeg、yt-dlp 第一次用到时从 Qiao 的 qiao-runtime 下载（src/media-tools.js，地址来自 QIAO_RUNTIME_BASE_URL）。
 *
 * 画面和台词的算法移植自 dsh-video-storyboard 0.6.7（github.com/SAOS-3624/dsh-video-storyboard，
 * Apache-2.0），一次性移植、之后在 Qiao 里自己维护，见 NOTICE。设计稿：
 * knowledge-base docs/superpowers/specs/2026-11-04-qiao-video-plugin-design.md。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖（sherpa-onnx 经 QIAO_DSH_PACKAGE 找）。
 */

import { storyboardToolSpec, zoomToolSpec } from './src/tool-spec.js';
import { toToolDefinition } from './src/tool-defs.js';
import * as storyboard from './src/tools/storyboard.js';
import * as zoom from './src/tools/zoom.js';
import { disposeLocalAsr, prepareTools } from './src/tools/shared.js';
import { readProgress, startProgress } from './src/progress.js';
import { isHttpUrl } from './src/url.js';
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = 'qiao-video';

/** 跑一次工具：按 callId 记进度（聊天里的进度卡来读），先备齐组件再干活。 */
async function withProgress(args, exec, run, ctx) {
  const progress = startProgress(exec?.callId, { link: typeof args?.input === 'string' && isHttpUrl(args.input) });
  try {
    await prepareTools(args?.input, exec?.signal, progress);
    const value = await run(ctx, args, exec, progress);
    progress.finish();
    return value;
  } catch (error) {
    progress.fail();
    throw error;
  }
}

/** 工具定义（不依赖 ctx 里的服务，测试也用它）。 */
export function createTools(ctx) {
  return [
    toToolDefinition(storyboardToolSpec(), (args, exec) => withProgress(args, exec, storyboard.execute, ctx)),
    toToolDefinition(zoomToolSpec(), (args, exec) => withProgress(args, exec, zoom.execute, ctx)),
  ];
}

export const PREFIX = '/qiao-video/v1';

/**
 * GET /qiao-video/v1/progress?callId=… → { kind, title, percent }（找不到是 404）。只读，按连接校验
 * （和 dsh-qiao-sessions 一样用 connection.requestRejection）。
 */
export function createRoutes({ reject }) {
  return (req, res) => {
    const send = (status, body) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify(body));
    };
    const rejection = reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET' || url.pathname !== `${PREFIX}/progress`) {
      send(404, { error: { code: 'not_found' } });
      return;
    }
    const progress = readProgress(url.searchParams.get('callId'));
    if (!progress) send(404, { error: { code: 'unknown_call' } });
    else send(200, progress);
  };
}

export function apply(ctx) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-video: ${message}`);
  // attachments 不进 inject：拿不到时工具照样注册，只是出不了图（shared.js 里运行期取）。
  ctx.inject(['tools'], (scope) => {
    for (const tool of createTools(scope)) {
      try {
        scope.effect(() => scope.tools.register(tool), `qiao-video: ${tool.name}`);
      } catch (error) {
        warn(`register ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
  // 进度卡读进度的接口（client.js）
  ctx.inject(['webServer', 'connection'], (scope) => {
    const handler = createRoutes({ reject: (req) => requestRejection(scope.connection, req) });
    scope.effect(() => scope.webServer.register({ kind: 'prefix', path: PREFIX, handler }), `qiao-video: ${PREFIX}`);
  });
  ctx.on?.('dispose', () => disposeLocalAsr());
}
