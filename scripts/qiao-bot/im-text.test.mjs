// Unit tests for qiao/im-text.js: what the chat shows of a message an IM bot passed on.
//
//   node --test qiao/im-text.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shownUserText } from '../../internal/app/plugins/qiao-bot/qiao/im-text.js'

const text = (value) => [{ type: 'text', text: value }]

test('a picture sent without text shows no note', () => {
  const content = [...text('<dsh_im_note>用户发来了图片，没有附带文字。结合前面的对话判断它的用途。</dsh_im_note>'), { type: 'image', data: 'x', mimeType: 'image/png' }]
  assert.equal(shownUserText(content), '')
})

test('files the IM bot saved show by name, after any text', () => {
  const manifest = '<dsh_im_files>\n' + JSON.stringify({ description: 'Files uploaded with this user message.', files: [{ name: '报价.xlsx', path: 'inbound/1/报价.xlsx' }, { path: 'inbound/1/图纸.pdf' }] }) + '\n</dsh_im_files>'
  assert.equal(shownUserText(text(`<dsh_im_note>用户发来了文件，没有附带文字。</dsh_im_note>\n\n${manifest}`)), '📎 报价.xlsx、图纸.pdf')
  assert.equal(shownUserText(text(`帮我核对一下\n\n${manifest}`)), '帮我核对一下\n📎 报价.xlsx、图纸.pdf')
})

test('the source block goes and the user\'s words stay as written', () => {
  assert.equal(shownUserText(text('<dsh_im_source>{"channel":"feishu"}</dsh_im_source>\n第三行的数字不对')), '第三行的数字不对')
  assert.equal(shownUserText(text('普通消息，没有 IM 的块')), '普通消息，没有 IM 的块')
  assert.equal(shownUserText(text('<dsh_im_files>not json</dsh_im_files>')), '')
})

test('a picture from IM shows as the picture alone: its label, notes and saved original are left out', () => {
  const manifest = '<dsh_im_files>\n' + JSON.stringify({ files: [{ name: '1-image-1.jpg', path: 'inbound/1/1-image-1.jpg', mediaType: 'image/jpeg' }, { name: '合同.pdf', path: 'inbound/1/合同.pdf' }] }) + '\n</dsh_im_files>'
  const content = [
    { type: 'text', text: '<dsh_im_note>用户发来了图片，没有附带文字。</dsh_im_note>' },
    { type: 'text', text: '<dsh_im_note>图片 1（原图文件：1-image-1.jpg）</dsh_im_note>' },
    { type: 'image', data: 'x', mimeType: 'image/jpeg' },
    { type: 'text', text: '<dsh_im_note>图片原文件已保存到工作区，文件清单中的图片序号与本条消息一致。</dsh_im_note>' },
    { type: 'text', text: manifest },
  ]
  assert.equal(shownUserText(content), '📎 合同.pdf')
  assert.equal(shownUserText(content.filter(block => !/合同/.test(block.text ?? '')).map(block => block.type === 'text' && block.text.includes('dsh_im_files') ? { type: 'text', text: '<dsh_im_files>\n' + JSON.stringify({ files: [{ name: '1-image-1.jpg', mediaType: 'image/jpeg' }] }) + '\n</dsh_im_files>' } : block)), '')
})

test('a picture that could not reach the model still shows by name', () => {
  const manifest = '<dsh_im_files>\n' + JSON.stringify({ files: [{ name: 'shot.png', mediaType: 'image/png' }] }) + '\n</dsh_im_files>'
  assert.equal(shownUserText([{ type: 'text', text: '<dsh_im_note>宿主拒绝了本次图片输入。</dsh_im_note>' }, { type: 'text', text: manifest }]), '📎 shot.png')
})

test('the same lines without a block, in messages sent before, are left out too', () => {
  const manifest = '<dsh_im_files>\n' + JSON.stringify({ files: [{ name: '1-image-1.jpg' }] }) + '\n</dsh_im_files>'
  const content = [
    { type: 'text', text: '图片 1（原图文件：1-image-1.jpg）' },
    { type: 'image', data: 'x', mimeType: 'image/jpeg' },
    { type: 'text', text: '图片原文件已保存到工作区，文件清单中的图片序号与本条消息一致。图片内容块可能经过缩放或压缩；需要查看细节时可用工具读取原文件。' },
    { type: 'text', text: manifest },
  ]
  assert.equal(shownUserText(content), '')
  assert.equal(shownUserText([{ type: 'text', text: '图片 1 里的第三行是错的' }]), '图片 1 里的第三行是错的')
})
