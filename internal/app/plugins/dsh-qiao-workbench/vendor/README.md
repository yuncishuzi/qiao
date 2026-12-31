# vendor

## xz-decompress.cjs

- 来源：npm `xz-decompress` 0.2.3（https://github.com/httptoolkit/xz-decompress），文件 `dist/package/xz-decompress.js` 原样拷来，内容没改；改名 .cjs（插件目录是 ESM，UMD 要按 CommonJS 加载）。
  包的 integrity：`sha512-O8v6HG8T0PrKBcpyWA13GkSYWFvncwzuzcLx5A7++l3HsE3atmoetXjIxrZ/JV/nbvSZ7WS4+3XvREZuVn+rEA==`
- 用途：解工作台依赖包（.tar.xz，lib/untar.js）。用户 12-10 定依赖统一用 xz（压缩率最高）。
- 内容：xz-embedded 编译成的 WebAssembly（内嵌 base64，16 KB），外面一层流式封装（XzReadableStream）。
  审过：不联网、不读写文件、不 eval；WebAssembly 实例化时 import 是空对象（拿不到任何宿主能力）。
- 许可：
  - xz-decompress / xzwasm：MIT，Copyright (c) Tim Perry、Steve Sanderson
  - xz-embedded：公有领域（Lasse Collin、Igor Pavlov，https://tukaani.org/xz/embedded.html）
  - walloc：MIT，Copyright (c) 2020 Igalia, S.L.（https://github.com/wingo/walloc）

MIT License 全文：

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
