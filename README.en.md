# Qiao

[简体中文](README.md) · **English** · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

**Website: [qiao.bot](https://qiao.bot)** · Mainland China: [qiao.iyunci.cn](https://qiao.iyunci.cn)

An AI assistant that runs on your own computer: a team of assistants you keep for the long run. It can operate the apps on your computer, and you can press a key and speak at any time to give it something to do.

> **Dual licensed.** Open source under [AGPL-3.0](LICENSE): free to use, with attribution kept. If you distribute a modified version or offer it as a network service, you must publish its source under the same license. Closed-source use, closed-source sale, or SaaS without publishing the source needs a [commercial license](COMMERCIAL_LICENSE.md) (in Chinese).

This is the community edition of Qiao. It needs no account and does not connect to Qiao's cloud. You bring your own model service.

## Features

- **Assistant team**: assistants that stay around, group chats, scheduled tasks.
- **Memory**: stored on your computer and usable offline; assistants and task mode share it. Incognito projects neither read nor write it.
- **Computer control**: reads the screen, clicks buttons and fills in forms in Mac apps (Windows is still in development, see below).
- **Quick input**: press a shortcut, then speak or type to hand over a task.
- **Documents**: create, edit and preview Word, PowerPoint and Excel files.
- **Workbenches**: dedicated interfaces for video editing, publishing and more (`packages/qiao-workbench`).
- **More**: built-in browser, calendar, IM bots (WeChat, Feishu, DingTalk, WeCom, QQ), backup and restore, search across conversations.

### Community and commercial editions

| | Community (this repository) | Commercial |
|---|---|---|
| Assistants, memory, documents | Yes | Yes |
| Knowledge base | No | Yes |
| Mobile app | No | Yes |
| Control another computer | No | Yes |
| Cloud computer | No | Yes (depends on plan) |
| AI image generation and editing | No | Yes (paid plans) |
| Assistants and skills shared by a team | No | Yes |
| Private deployment | No | Contact us |

See [qiao.bot](https://qiao.bot) for the commercial edition.

## Install

Download from [Releases](../../releases/latest):

| Computer | File |
|---|---|
| Mac (Apple silicon) | `qiao-darwin-arm64.dmg` |
| Mac (Intel) | `qiao-darwin-amd64.dmg` |
| Windows (x64, beta) | `Qiao-Setup-<version>.exe` |
| Windows (ARM, beta) | `Qiao-Setup-<version>-arm64.exe` |

Requires macOS 13.5 or later, or Windows 10 or later.

- The first launch downloads the runtime and Office components from GitHub (about 160 MB). After that the app opens offline. If GitHub is unreachable, turn on the system proxy in your proxy app and retry; Qiao follows the system proxy.
- The Mac packages are signed and notarized by Apple. The Windows installers are not signed yet: if Windows blocks one, choose "More info" → "Run anyway".
- New versions download by themselves and are applied after a restart.

## First use

The first launch asks you to connect a model. If you skip it, choose "Add model" later, or go to Settings → Custom models. The easiest option is **DeepSeek's official service**: enter one API key, the models are listed for you, and web search uses the same key.

For another service, choose "Add" and fill in the address, the API key and the protocol (OpenAI compatible, OpenAI Responses or Anthropic), then fetch the available models and tick the ones you want. The first model of the first service becomes the default, for assistants too.

**Computer control needs a model that can read images**; those are marked in the list. A new model the catalog does not know has no mark: if you are sure it reads images, expand it and tick "Image".

On the same page you can pick a small-task model for input suggestions, home page suggestions and checks before a message is sent. Without one, Qiao uses a lightweight-looking model of the default service (flash, mini and so on), or else the default model. Input and home page suggestions never run on the default large model.

Web search uses your DeepSeek key. Without it there is no web search.

## Computer control and quick input

In the packaged app these work on macOS only. On Windows, computer control is available only in development builds (`task dev`), and quick input is not supported.

- macOS asks for the Accessibility and Screen Recording permissions, and Microphone if you want to speak.
- **Qiao does not ask before every mouse or keyboard action**, and it can click the wrong thing. Try it in unimportant apps first, and keep it away from payments, transfers and production systems.
- The default shortcut is the right Option key. You can change it in Settings.
- Speech is recognized on your computer by default and recordings are not uploaded. The recognition model (about 240 MB) is downloaded the first time you speak, and works offline afterwards.

### Faster with Alibaba Cloud Model Studio (optional)

Enter your own key in Settings → Custom models → Model Studio (百炼), then turn on either item below. Both are off by default, and the key stays on your computer.

| Feature | What it does | Key | Sent to Model Studio |
|---|---|---|---|
| Decision model | Small decisions while operating the computer, faster and more accurate | Plan key (starts with `sk-sp-`); a pay-as-you-go key also needs a workspace ID | Text and screenshots of the window |
| Real-time speech recognition | Shows text while you speak | Pay-as-you-go only | Recordings, plus app names and the names of people and groups on screen |

Qiao works without them: small decisions are skipped or left to the main model, and speech is recognized locally.

## Where your data goes

Data is stored in the `Qiao Community` folder on your computer (`~/Library/Application Support` on Mac, `%APPDATA%` and `%LOCALAPPDATA%` on Windows), separate from the commercial edition. Conversations, file contents and screenshots are sent to the model service you configured. If you turn on the Model Studio features above, what the table lists is sent there.

The code still contains some interfaces to the commercial edition's cloud. They send requests only when given the platform's address and key, which this edition does not have; if your environment variables contain them, they are removed at startup.

## Run from source

You need Go 1.26 or later, [Task](https://taskfile.dev) and the Wails 3 command line. On Windows, use Git Bash.

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0
bash scripts/sync-dsh.sh        # downloads Node and DeepSeek Harness into vendor/dsh
DSH_EXE="$PWD/vendor/dsh/dsh" task dev
```

Build the app (into `bin`):

```bash
task package
```

The text recognition model (about 37 MB) is downloaded the first time you build or run.

## Releases

GitHub Actions builds the four packages (`.github/workflows/release.yml`). Change `app.version` and push a matching `v<version>` tag: the packages are published to Releases, and installed apps then get the update. Running the workflow by hand only builds.

The runtime and components live in a separate repository, one release per component; the address is `RUNTIME_BASE_URL` in `Taskfile.yml`. To host your own copy, set the repository variable `RUNTIME_BASE_URL`. The secrets for Mac signing and notarization are listed at the top of `release.yml`.

## Layout

| Folder | Contents |
|---|---|
| `internal/app` | Desktop shell (Go, Wails): windows, tray, runtime, the quick input box |
| `internal/app/plugins` | Feature plugins; `qiao-bot` is the assistant team, `dsh-qiao-desktop` is computer control and quick input |
| `internal/app/qiao.patch.yml` | Which plugins are installed and how they are configured |
| `cmd/qiao-see` | Local text and speech recognition |
| `packages/qiao-ui` | UI components; run `scripts/sync-qiao-ui.sh` after changing them |
| `packages/qiao-workbench` | Workbenches |
| `scripts` | Test and sync scripts |

"设计稿" and "spec" in code comments refer to internal documents that are not in this repository.

## Tests

```bash
go test -mod=mod ./internal/... ./cmd/...
vendor/dsh/node --test scripts/offline/offline.test.mjs   # what must work offline (on a Mac it really cuts off the network)
bash scripts/dsh-compat.sh      # starts the real runtime once, then runs the plugin tests
```

## License

- Code: [AGPL-3.0](LICENSE), with additional terms in [NOTICE](NOTICE); a [commercial license](COMMERCIAL_LICENSE.md) if you do not want to publish your source.
- Third-party code: under its own licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Name and logo: not licensed, see [TRADEMARK.md](TRADEMARK.md).
