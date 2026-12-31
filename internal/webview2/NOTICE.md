# internal/webview2 — third-party code

Go bindings for Microsoft WebView2, used by the Windows Browser tabs
(`internal/app/browser_windows.go`).

## Source

Copied from **github.com/wailsapp/wails/v3 v3.0.0-beta.16**, module path
`internal/webview2/`:

这份副本停在 beta.16，跟 `go.mod` 里的 Wails 版本（现在是 v3.1.0）是两回事：升级
`go.mod` 不会动这里的代码。如果以后要跟到 v3.1.0 或更新的版本，得按下面同一套方法（同一张
对照表、同样的改动和不拷贝的文件）重新同步一遍。

| Here | Upstream | Changes |
| --- | --- | --- |
| `*.go` in this directory (except the two Qiao files and the three `pkg/webview2` files below) | `internal/webview2/pkg/edge` | `package edge` → `package webview2`; import paths rewritten to the copies below |
| `ICoreWebView2Environment10.go`, `ICoreWebView2ControllerOptions.go`, `ICoreWebView2ControllerOptions2.go` | `internal/webview2/pkg/webview2` | none to the package or imports (already `package webview2`, no module imports); see below |
| `w32/` | `internal/webview2/internal/w32` | none (moved out of `internal/` so `internal/app` can name `w32.Rect`) |
| `webviewloader/` | `internal/webview2/webviewloader` | import path of `combridge` rewritten |
| `combridge/` | `internal/webview2/pkg/combridge` | none |

Not copied from `pkg/edge`: `chromium.go`, `chromium_386.go`,
`chromium_amd64.go`, `chromium_arm64.go` (Wails' own window wrapper, which
Qiao does not use) and every `*_test.go`.

`edge`, `w32`, `webviewloader` and `combridge` are Go `internal` packages of
the Wails module, so another module cannot import them; that is why the
dependencies of `pkg/edge` are copied with it.

Why not `github.com/wailsapp/go-webview2` v1.0.23: its callbacks with Go
`string` parameters (ExecuteScript, AddScriptToExecuteOnDocumentCreated,
CallDevToolsProtocolMethod completed handlers) panic in `windows.NewCallback`
at package init, `CreateCoreWebView2Controller` passes `&parentWindow` (a
pointer) instead of the HWND, and BOOL arguments are passed by pointer. Wails
v3's `pkg/edge` has these fixed (callbacks take `*uint16`).

## The `pkg/webview2` files (browser profiles)

Copied for the Windows Browser tabs' profiles. Edits, for compiling next to
the `pkg/edge` copies only:

- `ICoreWebView2Environment10.go`, `ICoreWebView2ControllerOptions2.go`:
  in `GetICoreWebView2Environment10` / `GetICoreWebView2ControllerOptions2`
  (declared upstream on `*ICoreWebView2`), `i.Vtbl` → `i.vtbl`, the field's
  name in `pkg/edge`'s `ICoreWebView2`.
- `upstream_shim.go` gains two aliases, the exported names these files use
  for `pkg/edge`'s unexported `iCoreWebView2CreateCoreWebView2ControllerCompletedHandler`
  and `iCoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler`.

Not used as they are, because upstream's generated `pkg/webview2` has bugs
there (left unchanged):

- Every derived interface's vtable lists only its own methods right after
  `IUnknownVtbl`. `ICoreWebView2Environment10` derives from Environment9 …
  Environment, so its three slots would call `CreateCoreWebView2Controller`,
  `CreateWebResourceResponse` and `GetBrowserVersionString`;
  `ICoreWebView2ControllerOptions2` likewise. The two getters above also ask
  the web view, not the environment / options, for the interface.
- `CreateCoreWebView2ControllerWithOptions` passes `&ParentWindow` (a
  pointer) instead of the HWND.
- `ICoreWebView2ControllerOptions.GetProfileName` passes the out-parameter's
  value (nil) instead of its address.

`qiao.go` therefore declares Environment10's full vtable (continuing the
copied `ICoreWebView2Environment3`'s) and calls
`CreateCoreWebView2ControllerOptions` / `CreateCoreWebView2ControllerWithOptions`
through it. `ICoreWebView2ControllerOptions` derives from `IUnknown`
directly, so its vtable is right; its `PutProfileName` is used as copied.
The profile's data is cleared through `ICoreWebView2_13::get_Profile` and
`ICoreWebView2Profile2::ClearBrowsingDataAll`, whose full vtables are also
declared in `qiao.go` (none of their files is copied).

## Qiao's own files

Not from upstream, written for Qiao:

- `upstream_shim.go` — `boolToInt` (upstream's body, from the uncopied
  `chromium.go`), an empty `Chromium` type two copied files refer to, and the
  two handler aliases above.
- `qiao.go` — the exported surface the Browser tabs use (environment,
  controller, events, DevTools protocol calls). Interfaces the copied files do
  not wrap follow the method order of WebView2's IDL as Wails' generated
  `internal/webview2/pkg/webview2` records it (`ICoreWebView2_4` there lists
  only its own methods; here it extends the inherited vtable of the copied
  `ICoreWebView2_3`).

## Licenses

`pkg/edge`, `pkg/webview2`, `internal/w32` and `pkg/combridge` are under the Wails license:

```
MIT License

Copyright (c) 2018-Present Lea Anthony

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`webviewloader/` is a Go port of OpenWebView2Loader and carries its own ISC
license, copied alongside it as `webviewloader/LICENSE` (Copyright (c) 2020
John Chadwick, Copyright (c) 2022 Wails Project Developers).

## Known `go vet` findings in the copied code

上游代码有 6 处 unsafe.Pointer 转换，go vet 会报 possible misuse of unsafe.Pointer，属上游原样，未修改。

The six places: `combridge/iunknown_impl.go`, `combridge/syscall.go`,
`webviewloader/syscall.go` (two), `ICoreWebView2WebResourceResponse.go`,
`corewebview2.go`. Each converts an address native code owns (GlobalAlloc,
CoTaskMemAlloc, a COM interface pointer) back to a pointer.

同样，`gofmt -l` 会列出部分拷贝文件（上游没有 gofmt），也保持原样。
