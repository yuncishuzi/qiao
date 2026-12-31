// What a chat shows of a user message. An IM bot (Qiao's qiao-im) adds context
// for the model inside <dsh_im_…> blocks: where the message came from, the files
// it saved to the workspace, a note on a picture or file sent without text. The
// model reads them; the chat leaves them out and names the saved files instead,
// except the originals of pictures the message already shows.
import { textOf } from '../src/host/text.js'

const IM_BLOCK = /<(dsh_im_[a-z_]+)>([\s\S]*?)<\/\1>/g

// The same model-only lines in messages from before qiao-im put them in a block:
// a whole text block that is one of them is left out too.
const BARE_IM_LINES = [
  /^图片 \d+（原图文件：[^）]*）$/, /^图片原文件已保存到工作区/, /^部分图片未直接提供给模型/, /^宿主拒绝了本次图片输入/, /^当前会话模型不支持直接接收图片输入/,
  /^Image \d+ \(original file: [^)]*\)$/, /^Original images are saved in the workspace/, /^Some images were not provided directly to the model/,
  /^The Host rejected the image input/, /^The current session model does not accept direct image input/,
]

const PICTURE = /\.(?:png|jpe?g|gif|webp|bmp|heic|heif|tiff?)$/i

/**
 * File names from a <dsh_im_files> manifest, or none when it cannot be read.
 * With pictures in the message, saved pictures are left out: they are the
 * originals of the pictures it shows.
 */
function fileNames(body, withPictures) {
  try {
    const files = JSON.parse(body.trim())?.files
    if (!Array.isArray(files)) return []
    return files
      .filter(file => !withPictures || !(String(file?.mediaType ?? '').startsWith('image/') || PICTURE.test(String(file?.name ?? file?.path ?? ''))))
      .map(file => (typeof file?.name === 'string' && file.name.trim()) || (typeof file?.path === 'string' ? file.path.split('/').pop() : ''))
      .filter(Boolean)
  } catch {
    return []
  }
}

/** The text of a user message as the chat shows it. */
export function shownUserText(content) {
  const withPictures = Array.isArray(content) && content.some(block => block?.type === 'image')
  const names = []
  const kept = (Array.isArray(content) ? content : []).filter(block => !(block?.type === 'text' && typeof block.text === 'string' && BARE_IM_LINES.some(line => line.test(block.text.trim()))))
  const text = textOf(kept)
    .replace(IM_BLOCK, (_, tag, body) => {
      if (tag === 'dsh_im_files') names.push(...fileNames(body, withPictures))
      return ''
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  const files = names.length > 0 ? `📎 ${names.join('、')}` : ''
  return [text, files].filter(Boolean).join('\n')
}
