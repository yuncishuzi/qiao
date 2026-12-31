/**
 * storyboard/tool-spec.js — 视频识别那四个工具的 schema 与兜底校验。
 *
 * `video_storyboard` / `video_zoom` / `video_probe` / `video_locate` 的契约都在这里。
 * 陪看那份不在这里 —— `watch_together` 属于另一个包 `dsh-watch-together`，
 * 契约在它的 `src/tool-spec.js`。两边各自持有自己的契约，谁也别去对方目录里改。
 *
 * ## 为什么这份文件值得单独存在
 *
 * 宿主是**按 schema 过滤参数**的：handler 读了、schema 没声明的参数会被静默丢掉，不报错。
 * 这个病今天一次性暴露成四个 PR（#24 #26 #33 + 审计自己扫出来的 loop/ocr/scanHeight/adaptive）。
 * 所以"handler 读了哪些 args"必须能被静态扫出来 —— 一个文件里塞五个 handler 就扫不出边界，
 * 一个文件里塞五份 schema 就会让人改错地方。
 *
 * 加参数时跑 `test/schema-audit.test.mjs`。
 */

/**
 * tool-spec.js — 工具定义（**不含 execute**）。
 *
 * 单独抽出来是为了让 test/contract.test.mjs 能把同一份 spec 丢给宿主真实的
 * `defineTool` 编译一遍。这一步必须做：schema 用了宿主不认的关键字时，
 * `ctx.tools.register()` 会在 apply() 阶段抛错，整棵插件树（连带应用）都起不来。
 *
 * 宿主支持的子集（见 @deepseek-ai/dsh-tools 的 ValueSchemaSpec）：
 *   string / number / integer / boolean / null / array(items) / object(properties, additionalProperties) / json / oneOf
 * **不支持** minimum、maximum、pattern、maxItems、minLength、format 等注解式约束。
 * 所以取值范围（比如 cells 1..16）写在 description 里，由 execute 兜底校验。
 */

export const TOOL_NAME = 'video_storyboard';
export const ZOOM_TOOL_NAME = 'video_zoom';

/* ---- 少用的参数收进 `advanced` ---------------------------------------------
 *
 * 每次模型调用都带着全部工具定义：两个视频工具原来合计约 2.8k token，其中大半是调画面切分、
 * 取帧、下载的细项，几乎只在用户点名要某种效果时才用（2026-11-08 量过）。这些参数改成放进一个
 * `advanced` 对象，参数表里只留一行列出名字；含义在 dryRun 的手册里。执行前 tool-defs.js 把它们
 * 展开回原来的顶层参数，handler 与校验都不用改。
 */
const ADVANCED_NOTE = 'Rarely needed tuning, as one object, e.g. {"cutFloor":60}. Keys: ';
const STORYBOARD_ADVANCED = ['scanGap', 'integral', 'integralSeconds', 'tierMap', 'cutFloor', 'budget', 'maxFrames',
  'pick', 'burn', 'transcriptFile', 'scanHeight', 'cookies', 'allowAnonymous', 'sourceHash'];
const ZOOM_ADVANCED = ['scanGap', 'integral', 'integralSeconds', 'tierMap', 'cutFloor', 'strategy', 'pick', 'burn',
  'transcriptFile', 'zoomHeight', 'scanHeight', 'cookies', 'allowAnonymous', 'sourceHash'];

/** 把 `keys` 从参数表挪进 `advancedParameters`，参数表加一个 `advanced`（任意 JSON）。 */
function withAdvanced(spec, keys, manual) {
  const parameters = {};
  const advancedParameters = {};
  for (const [name, value] of Object.entries(spec.parameters)) {
    if (keys.includes(name)) advancedParameters[name] = value;
    else parameters[name] = value;
  }
  parameters.advanced = { type: 'json', description: `${ADVANCED_NOTE}${keys.join(', ')}.${manual}` };
  return { ...spec, parameters, advancedParameters };
}

export function storyboardToolSpec() {
  return withAdvanced(fullStoryboardSpec(), STORYBOARD_ADVANCED, ' dryRun prints what each does.');
}

export function zoomToolSpec() {
  return withAdvanced(fullZoomSpec(), ZOOM_ADVANCED, ' Same meaning as in video_storyboard.');
}

/* ---- 多个工具共用的参数文案 ----------------------------------------------
 *
 * `video_storyboard` 与 `video_zoom` 接受的是同一批内容参数（scanGap / integral /
 * integralSeconds / tierMap），以前每处各抄一遍。文案抄两遍的下场已经踩过：
 * 改了一处忘了另一处，schema 与实现说的不是一回事（0.6.1 修的就是这个）。
 * 语义确实相同的东西，文案就只该有一份。
 */
const DESC_SCAN_GAP = 'Min seconds between cuts (0 = merge none).';
const DESC_INTEGRAL = 'Add frames inside long takes (default true).';
const DESC_INTEGRAL_SECONDS = 'Change per sampled frame, 1-30 (default 6); NOT "N s per frame".';
const DESC_TIER_MAP = 'Override tiers: {"1":3,"5":4} → tier 1..8.';
// probe / locate / 段图那三个工具都只做"读"，cookies 只用来取流，一句话就够。

function fullStoryboardSpec() {
  return {
    name: TOOL_NAME,
    description: [
      'Turn a video into storyboard images you can cite (cell 7 = 00:12.76-00:31.40), instead of',
      'guessing what is in it. Use it whenever the user sends or names a video and wants to know what is',
      'in it, its style, or what is said.',
      '',
      'INPUT: a video file the user attached shows up in their message as',
      '`[File "x.mp4" (...): verbatim read-only copy saved at "<path>". ...]` — pass that saved path as',
      '`input`. Any other local path, or an http(s) link to a video page (Bilibili, YouTube, ...), works too.',
      'Speech is transcribed locally (SenseVoice) with emotion / sound-event tags; the first run downloads',
      'the speech model once (~240 MB) and may come back without a transcript while it downloads.',
      '',
      'COST — read before passing any size option. Images bill by PIXELS on a 42px grid: anything',
      'under 544×544 is charged as 544×544 (~192 tokens), one image tops out ~994. Default 800x450',
      '= ~222 tokens, and the frame count does not change that. The text index is billed on top and',
      'is often the bigger bill.',
      '- **Do not pass `strategy`** unless the user asked for a specific look: "auto" already picks',
      '  the cheapest readable policy and prints what the others would have cost. "full" means',
      '  BIGGER cells = MORE images, never a safe default.',
      '- Videos up to ~5 minutes: just call it (one image covers about 4 minutes) — no dryRun first.',
      '  Longer or unknown length? `dryRun: true` returns the cut count plus each policy\'s image count',
      '  for zero image tokens — then call again with your choice.',
      '- Long film / episode: read it in windows (`from` + `segment`), not in one overview.',
      '',
      'WHAT YOU GET: one frame per shot — a 20 s take gets a full-width cell, a machine-gun montage',
      'gets 1/8 cells. Cells are numbered across images, so you can cite a moment or ask for a',
      'close-up with video_zoom({ cellId: 7 }). The index never repeats the same sentence twice.',
    ].join('\n'),
    parameters: {
      input: {
        type: 'string',
        required: true,
        description: 'Local path (an attachment\'s saved path) or http(s) video link. Required.',
      },
      from: {
        type: 'number',
        description: 'Start seconds (default 0).',
      },
      to: {
        type: 'number',
        description: 'End seconds — or give `segment` with `from`.',
      },
      scanGap: {
        type: 'number',
        description: 'Min seconds between cuts (0 = merge none).',
      },
      integral: {
        type: 'boolean',
        description: 'Add frames inside long takes (default true).',
      },
      integralSeconds: {
        type: 'number',
        description: 'Change per sampled frame, 1-30 (default 6); NOT "N s per frame".',
      },
      maxFrames: {
        type: 'integer',
        description: 'Cap on frames (0 = no cap).',
      },
      tierMap: {
        type: 'object',
        description: 'Override tiers: {"1":3,"5":4} → tier 1..8.',
        properties: {
          '1': { type: 'integer' },
          '2': { type: 'integer' },
          '3': { type: 'integer' },
          '4': { type: 'integer' },
          '5': { type: 'integer' },
          '6': { type: 'integer' },
          '7': { type: 'integer' },
          '8': { type: 'integer' },
        },
        additionalProperties: false,
      },
      maxSheets: {
        type: 'integer',
        description: 'Cap on images (0 = no cap).',
      },
      strategy: {
        type: 'string',
        enum: ['auto', 'compact', 'standard', 'skim', 'full', 'brief'],
        description: 'Size policy. Omit → auto picks the cheapest readable one.',
      },
      cutFloor: {
        type: 'integer',
        description: 'Shot-change sensitivity, 0-255 (omit → 80). 80 suits documentary/film '
          + '(long shots, sparse cuts); 60 suits short-form/fast-cut content (median shot < 3s). '
          + 'Lower detects more shots: more images and tokens, but fewer torn-together scenes.',
      },
      budget: {
        type: 'integer',
        description: 'Pixels per image (default 360000 = 798x449 ≈222 tokens).',
      },
      dryRun: {
        type: 'boolean',
        description: 'Plan only: cut count + per-policy image counts, no image. Also returns the manual.',
      },
      segment: {
        type: 'integer',
        description: 'Window seconds when only `from` given (default 300).',
      },
      pick: {
        type: 'string',
        enum: ['sharp', 'mid', 'thumb'],
        description: 'Frame choice: sharp (default) / mid / thumb.',
      },
      burn: {
        type: 'string',
        enum: ['index', 'none'],
        description: 'Burn cell numbers: index (default) / none.',
      },
      transcript: {
        type: 'string',
        enum: ['auto', 'off'],
        description: 'auto (default) or off.',
      },
      transcriptFile: {
        type: 'string',
        description: 'Existing SRT/JSON transcript → skips track and ASR.',
      },
      quality: {
        type: 'string',
        enum: ['low', 'medium', 'high'],
        description: 'Link download height: low/medium/high = 360/720/1080p.',
      },
      scanHeight: {
        type: 'integer',
        description: 'Exact link download height (wins over quality).',
      },
      cookies: {
        type: 'string',
        description: 'cookies.txt for links (normally not needed: Qiao uses the user\'s browser sign-in when allowed).',
      },
      allowAnonymous: {
        type: 'boolean',
        description: 'Allow links without cookies (default false).',
      },
      detail: {
        type: 'string',
        enum: ['low', 'med', 'high'],
        description: 'Transcript chars per cell: low 60 / med 120 / high 400.',
      },
      cellRange: {
        type: 'array',
        items: { type: 'integer' },
        description: 'Render only cells [first,last] of the text index.',
      },
      textOnly: {
        type: 'boolean',
        description: 'Text index only — no image, no frame decode.',
      },
      sourceHash: {
        type: 'boolean',
        description: 'Internal: scan cache key.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true, description: 'The addressable cell index for the model.' },
          images: {
            type: 'array',
            required: true,
            items: { type: 'json' },
            description: 'Committed image attachments, one per storyboard sheet.',
          },
        },
      },
      render(args, value) {
        return [
          ...value.images.map((attachment) => ({ type: 'image', attachment })),
          { type: 'text', text: value.text },
        ];
      },
    },
    timeoutMs: 300_000,
    isConcurrencySafe() {
      return true;
    },
  };
}

/**
 * 第二个工具：一段的近距离重看。与 storyboard 共用管线，只是把窗口收窄、格数调少，
 * 于是每格能分到接近原生分辨率的像素。
 */
function fullZoomSpec() {
  return {
    name: ZOOM_TOOL_NAME,
    description: [
      'Re-read a short window at higher per-cell resolution.',
      '',
      'Use it after video_storyboard when one cell needs a closer look ("what is on screen at',
      '01:12-01:20?"). Returns ONE image with few large cells (default 6), so faces, subtitles and',
      'on-screen text become legible where a 16-cell overview cannot.',
      '',
      'Keep the window short. For another wide pass use video_storyboard. Costs one image (~233',
      'tokens at the default canvas).',
    ].join('\n'),
    parameters: {
      input: {
        type: 'string',
        required: true,
        description: 'Local path (an attachment\'s saved path) or http(s) video link. Required.',
      },
      from: { type: 'number', description: 'Window start in seconds. Required unless cellId is given.' },
      to: { type: 'number', description: 'Window end in seconds. Required unless cellId is given.' },
      scanGap: {
        type: 'number',
        description: 'Min seconds between cuts (0 = merge none).',
      },
      integral: {
        type: 'boolean',
        description: 'Add frames inside long takes (default true).',
      },
      integralSeconds: {
        type: 'number',
        description: 'Change per sampled frame, 1-30 (default 6); NOT "N s per frame".',
      },
      maxFrames: {
        type: 'integer',
        description: 'Frames in this window (default 9, max 48).',
      },
      tierMap: {
        type: 'object',
        description: 'Override tiers: {"1":3,"5":4} → tier 1..8.',
        properties: {
          '1': { type: 'integer' },
          '2': { type: 'integer' },
          '3': { type: 'integer' },
          '4': { type: 'integer' },
          '5': { type: 'integer' },
          '6': { type: 'integer' },
          '7': { type: 'integer' },
          '8': { type: 'integer' },
        },
        additionalProperties: false,
      },
      maxSheets: {
        type: 'integer',
        description: 'Cap on images (default 1).',
      },
      strategy: {
        type: 'string',
        enum: ['full', 'standard', 'compact', 'skim', 'brief'],
        description: 'Size policy, default full.',
      },
      // zoom 的窗口通常只有几十秒、格数很少，切点门槛对结果影响极小；
      // 声明它纯粹是因为 boardOptions 共用了同一批参数（schema 审计要求两边一致）。
      cutFloor: {
        type: 'integer',
        description: 'Shot-change sensitivity, 0-255 (omit → 80). Rarely matters for zoom.',
      },
      pick: {
        type: 'string',
        enum: ['sharp', 'mid', 'thumb'],
        description: 'Frame choice: sharp (default) / mid / thumb.',
      },
      burn: {
        type: 'string',
        enum: ['index', 'none'],
        description: 'Burn cell numbers: index (default) / none.',
      },
      transcript: {
        type: 'string',
        enum: ['auto', 'off'],
        description: 'auto (default) or off.',
      },
      transcriptFile: {
        type: 'string',
        description: 'Existing SRT/JSON transcript → skips track and ASR.',
      },
      detail: {
        type: 'string',
        enum: ['low', 'med', 'high'],
        description: 'Transcript chars per cell: low 60 / med 120 / high 400.',
      },
      cellId: {
        type: 'integer',
        description: 'Cell number from the last storyboard of this input.',
      },
      quality: {
        type: 'string',
        enum: ['low', 'medium', 'high'],
        description: 'Close-up height: low/medium/high = 480/720/1080p.',
      },
      zoomHeight: {
        type: 'integer',
        description: 'Read the original stream at this height (default 1080).',
      },
      scanHeight: {
        type: 'integer',
        description: 'Fallback scan copy height (default 360).',
      },
      cookies: {
        type: 'string',
        description: 'cookies.txt for links (normally not needed: Qiao uses the user\'s browser sign-in when allowed).',
      },
      allowAnonymous: {
        type: 'boolean',
        description: 'Allow links without cookies (default false).',
      },
      sourceHash: {
        type: 'boolean',
        description: 'Internal: scan cache key.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true, description: 'Cell index for this window.' },
          images: { type: 'array', required: true, items: { type: 'json' } },
        },
      },
      render(args, value) {
        return [
          ...value.images.map((attachment) => ({ type: 'image', attachment })),
          { type: 'text', text: value.text },
        ];
      },
    },
    timeoutMs: 300_000,
    isConcurrencySafe() {
      return true;
    },
  };
}


/** execute 内部兜底校验（schema 子集不支持 minimum/maximum，只能在这里挡） */
export function validateToolArgs(args) {
  const problems = [];
  if (!args?.input || typeof args.input !== 'string') problems.push('input is required');
  if (args.maxFrames !== undefined
    && (!Number.isInteger(args.maxFrames) || args.maxFrames < 0 || args.maxFrames > 10_000)) {
    problems.push('maxFrames must be an integer 0..10000 (0 = no cap)');
  }
  if (args.strategy !== undefined
    && !['auto', 'full', 'standard', 'compact', 'skim', 'brief',
      'quality', 'balanced', 'saver', 'frugal', 'thrifty', 'ultra'].includes(args.strategy)) {
    problems.push("strategy must be 'auto' | 'compact' | 'standard' | 'skim' | 'full' | 'brief'"
      + ' (old names quality/balanced/saver/frugal/thrifty/ultra are still accepted)');
  }
  if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') {
    problems.push('dryRun must be a boolean');
  }
  if (args.scanGap !== undefined
    && (typeof args.scanGap !== 'number' || !(args.scanGap >= 0) || args.scanGap > 30)) {
    problems.push('scanGap must be a number 0..30 seconds (0 = do not merge cuts)');
  }
  if (args.integral !== undefined && typeof args.integral !== 'boolean') {
    problems.push('integral must be a boolean');
  }
  if (args.integralSeconds !== undefined
    && (typeof args.integralSeconds !== 'number'
      || !(args.integralSeconds >= 1) || args.integralSeconds > 30)) {
    problems.push('integralSeconds must be a number 1..30');
  }
  if (args.budget !== undefined
    && (!Number.isInteger(args.budget) || args.budget < 64_000 || args.budget > 1_690_000)) {
    problems.push('budget must be an integer 64000..1690000 (pixels per image; 1.69M = 1300x1300 cap)');
  }
  if (args.maxSheets !== undefined
    && (!Number.isInteger(args.maxSheets) || args.maxSheets < 0 || args.maxSheets > 64)) {
    problems.push('maxSheets must be an integer 0..64 (0 = no cap)');
  }
  if (args.tierMap !== undefined) {
    const m = args.tierMap;
    if (typeof m !== 'object' || m === null || Array.isArray(m)) {
      problems.push('tierMap must be an object like {"1":3,"5":4}');
    } else {
      for (const [k, v] of Object.entries(m)) {
        const key = Number(k);
        if (!Number.isInteger(key) || key < 1 || key > 8) {
          problems.push(`tierMap keys must be tiers 1..8 (got "${k}")`);
        } else if (!Number.isInteger(v) || v < 1 || v > 8) {
          problems.push(`tierMap["${k}"] must be a tier 1..8`);
        }
      }
    }
  }
  if (args.segment !== undefined
    && (!Number.isInteger(args.segment) || args.segment < 30 || args.segment > 3600)) {
    problems.push('segment must be an integer 30..3600 (seconds)');
  }
  if (args.from !== undefined && args.from < 0) problems.push('from must be >= 0');
  if (args.maxStrips !== undefined && (!Number.isInteger(args.maxStrips) || args.maxStrips < 1 || args.maxStrips > 40)) {
    problems.push('maxStrips must be an integer 1..40');
  }
  if (args.times !== undefined
    && (!Array.isArray(args.times) || !args.times.every((v) => Number.isFinite(v) && v >= 0))) {
    problems.push('times must be an array of non-negative seconds');
  }
  if (args.band !== undefined
    && (!Array.isArray(args.band) || args.band.length !== 2
      || !args.band.every((v) => Number.isFinite(v) && v >= 0 && v <= 1))) {
    problems.push('band must be [y0, y1] as fractions 0..1');
  }
  if (args.to !== undefined && args.from !== undefined && args.to <= args.from) {
    problems.push('to must be greater than from');
  }
  if (args.minGap !== undefined && !(args.minGap >= 0)) problems.push('minGap must be >= 0');
  if (args.transcript !== undefined && !['auto', 'off'].includes(args.transcript)) {
    problems.push("transcript must be 'auto' or 'off'");
  }
  if (args.cellRange !== undefined) {
    const r = args.cellRange;
    if (!Array.isArray(r) || r.length !== 2 || r.some((v) => !Number.isInteger(v))) {
      problems.push('cellRange must be two integers: [first, last]');
    } else if (r[0] < 1 || r[1] < r[0]) {
      problems.push('cellRange must satisfy 1 <= first <= last');
    }
  }
  if (args.textOnly !== undefined && typeof args.textOnly !== 'boolean') {
    problems.push('textOnly must be a boolean');
  }
  if (args.sourceHash !== undefined && typeof args.sourceHash !== 'boolean') {
    problems.push('sourceHash must be a boolean');
  }
  if (args.detail !== undefined && !['low', 'med', 'high'].includes(args.detail)) {
    problems.push("detail must be 'low', 'med' or 'high'");
  }
  if (args.transcriptFile !== undefined
    && (typeof args.transcriptFile !== 'string' || args.transcriptFile.trim() === '')) {
    problems.push('transcriptFile must be a non-empty path');
  }
  if (args.scanHeight !== undefined
    && (!Number.isInteger(args.scanHeight) || args.scanHeight < 120 || args.scanHeight > 2160)) {
    problems.push('scanHeight must be an integer 120..2160');
  }
  if (args.quality !== undefined && !['low', 'medium', 'high'].includes(args.quality)) {
    problems.push('quality must be one of low / medium / high');
  }
  if (args.cookies !== undefined && (typeof args.cookies !== 'string' || args.cookies.trim() === '')) {
    problems.push('cookies must be a non-empty path');
  }
  if (args.allowAnonymous !== undefined && typeof args.allowAnonymous !== 'boolean') {
    problems.push('allowAnonymous must be a boolean');
  }
  return problems;
}

/** video_zoom 的兜底校验 */
export function validateZoomArgs(args) {
  const problems = [];
  if (!args?.input || typeof args.input !== 'string') problems.push('input is required');
  const hasCell = args?.cellId !== undefined && args?.cellId !== null;
  if (!hasCell) {
    if (!(args?.from >= 0)) problems.push('from is required and must be >= 0 (or pass cellId)');
    if (!(args?.to > 0)) problems.push('to is required and must be > 0 (or pass cellId)');
  } else if (!Number.isInteger(args.cellId) || args.cellId < 1) {
    problems.push('cellId must be a positive integer');
  }
  if (args?.from !== undefined && args?.to !== undefined && args.to <= args.from) {
    problems.push('to must be greater than from');
  }
  if (args.maxFrames !== undefined
    && (!Number.isInteger(args.maxFrames) || args.maxFrames < 0 || args.maxFrames > 200)) {
    problems.push('maxFrames must be an integer 0..200 (0 = no cap)');
  }
  if (args.strategy !== undefined
    && !['full', 'standard', 'compact', 'skim', 'brief',
      'quality', 'balanced', 'saver', 'frugal', 'thrifty', 'ultra'].includes(args.strategy)) {
    problems.push("strategy must be 'full' | 'standard' | 'compact' | 'skim' | 'brief'");
  }
  if (args.zoomHeight !== undefined
    && (!Number.isInteger(args.zoomHeight) || args.zoomHeight < 120 || args.zoomHeight > 2160)) {
    problems.push('zoomHeight must be an integer 120..2160');
  }
  if (args.cookies !== undefined && (typeof args.cookies !== 'string' || args.cookies.trim() === '')) {
    problems.push('cookies must be a non-empty path');
  }
  if (args.allowAnonymous !== undefined && typeof args.allowAnonymous !== 'boolean') {
    problems.push('allowAnonymous must be a boolean');
  }
  if (args.transcript !== undefined && !['auto', 'off'].includes(args.transcript)) {
    problems.push("transcript must be 'auto' or 'off'");
  }
  if (args.transcriptFile !== undefined
    && (typeof args.transcriptFile !== 'string' || args.transcriptFile.trim() === '')) {
    problems.push('transcriptFile must be a non-empty path');
  }
  if (args.detail !== undefined && !['low', 'med', 'high'].includes(args.detail)) {
    problems.push("detail must be 'low', 'med' or 'high'");
  }
  if (args.scanHeight !== undefined
    && (!Number.isInteger(args.scanHeight) || args.scanHeight < 120 || args.scanHeight > 2160)) {
    problems.push('scanHeight must be an integer 120..2160');
  }
  if (args.sourceHash !== undefined && typeof args.sourceHash !== 'boolean') {
    problems.push('sourceHash must be a boolean');
  }
  return problems;
}
