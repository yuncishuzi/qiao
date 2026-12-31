package app

import (
	"net/url"
	"strings"
	"sync"
)

const (
	localeZH        = "zh"
	localeEN        = "en"
	localePrefEvent = "qiao:locale"
)

var (
	localeOnce sync.Once
	localePref string
)

func parseLocalePreference(raw string) string {
	return normalizeLocale(parseYAMLPreference(raw, "locale"))
}

func normalizeLocale(pref string) string {
	switch strings.ToLower(pref) {
	case "en", "en-us", "en-gb":
		return localeEN
	case "zh", "zh-cn", "zh-hans", "zh-tw", "zh-hant":
		return localeZH
	default:
		return ""
	}
}

func readLocalePreference() string {
	if pref := normalizeLocale(dshPreference("locale")); pref != "" {
		return pref
	}
	return localeZH
}

// loadStartupLocale reads Harness locale.preference once. Later UI language
// changes are picked up the next time the shell starts.
func loadStartupLocale() string {
	localeOnce.Do(func() {
		localePref = readLocalePreference()
	})
	return localePref
}

// prepPageURL is the welcome window's page: its language, and the version
// it shows under the wordmark from the first paint.
func prepPageURL() string {
	q := url.Values{}
	if loadStartupLocale() == localeEN {
		q.Set("lang", "en")
	}
	if v := shellVersion(); v != "" {
		if l := flavorLabel(); l != "" {
			v += " " + l
		}
		q.Set("v", v)
	}
	if len(q) == 0 {
		return "/"
	}
	return "/?" + q.Encode()
}

type uiText struct {
	Downloading       string
	Installing        string
	SelectingSource   string
	InstallingClient  string
	RestoringBackup   string
	ImportingContent  string
	InstallingAgent   string
	InstallingOffice  string
	InstallingBrowser string
	// 下载阶段（installZip 的 download）：和上面的「正在安装 X 组件」分开，下载时不说安装。
	DownloadingAgent   string
	DownloadingOffice  string
	DownloadingBrowser string
	UpdatingRuntime    string
	OfferApp           string
	OfferBoth          string
	OfferDSH           string
	UpdateNow          string
	Client             string
	Runtime            string
	NPMMissing         string
	NPMFailed          string
	DisableRestart     string
	RecoverFail        string
	// Switching workspaces from the account menu (workspace_switch.go).
	ShowWindow string
	QuitApp    string
	// Quitting with opened chats nobody dealt with (inboxquit.go); %d is people.
	RestartToUpdate     string
	UpdateOpenedImage   string
	UpdateInstallFailed string
	// Manual "check for updates" (updatecheck.go): the menu item, and the
	// notification a check started from a menu ends with.
	CheckForUpdates    string
	UpdateCurrentTitle string
	UpdateCurrentBody  string
	UpdateReadyTitle   string
	UpdateReadyBody    string
	UpdateFailedTitle  string
	UpdateFailedBody   string
	UpdateDevBuild     string
	// Double-clicking a new qiao.exe while the installed one runs
	// (install_running_windows.go): ask to quit it first.
	ReplaceRunningTitle  string
	ReplaceRunningBody   string
	ReplaceRunningFailed string
	// The first-install folder line on the prep page (firstinstall.go):
	// why a picked folder cannot be used, and an install that failed.
	InstallReasons map[string]string
	InstallFailed  string
	// The uninstall window's red line (uninstall_window.go).
	UninstallRunning string
	UninstallFailed  string
	// The native box when the uninstall window cannot start.
	UninstallTitle        string
	UninstallFallbackBody string
	// No WebView2 Runtime on the computer (webview2_windows.go): native
	// boxes before any window. *Plain are the MessageBox stand-ins (Yes/No)
	// when task dialogs are unavailable.
	WebView2AskTitle       string
	WebView2AskBody        string
	WebView2AskPlain       string
	WebView2Install        string
	WebView2Quit           string
	WebView2Installing     string
	WebView2InstallingBody string
	WebView2Cancel         string
	WebView2FailedTitle    string
	WebView2FailedBody     string
	WebView2FailedPlain    string
	WebView2Download       string
	WebView2WaitTitle      string
	WebView2WaitBody       string
	WebView2OpenFailed     string // %s: the download address
}

var (
	uiZH = uiText{
		Downloading:          "正在下载…",
		Installing:           "正在安装…",
		SelectingSource:      "正在选择下载源…",
		InstallingClient:     "正在安装客户端…",
		RestoringBackup:      "正在从备份恢复…",
		ImportingContent:     "正在把个人工作区的内容放进团队…",
		InstallingAgent:      "正在安装 Agent 组件…",
		InstallingOffice:     "正在安装 Office 组件…",
		InstallingBrowser:    "正在安装浏览器组件…",
		DownloadingAgent:     "正在下载 Agent 组件…",
		DownloadingOffice:    "正在下载 Office 组件…",
		DownloadingBrowser:   "正在下载浏览器组件…",
		UpdatingRuntime:      "正在更新运行时到 %s…",
		OfferApp:             "客户端有新版本，更新后会重启。",
		OfferBoth:            "将一并更新客户端和运行时。",
		OfferDSH:             "运行时有新版本，更新后会重新启动 Qiao。",
		UpdateNow:            "立即更新",
		Client:               "客户端",
		Runtime:              "运行时",
		NPMMissing:           "未找到 npm，无法更新全局 dsh",
		NPMFailed:            "npm i -g 失败: %s",
		DisableRestart:       "禁用并重启",
		RecoverFail:          "Qiao 插件加载失败",
		ShowWindow:           "显示 Qiao",
		QuitApp:              "退出 Qiao",
		RestartToUpdate:      "重启以更新到 %s",
		UpdateOpenedImage:    "没能自动替换 Qiao，已打开新版安装包：把 Qiao 拖进「应用程序」覆盖旧版即可。",
		UpdateInstallFailed:  "这次更新没装上，Qiao 还是原来的版本，可以照常使用。稍后可再点「重启以更新」，或到 GitHub 下载安装包覆盖安装。（%v）",
		CheckForUpdates:      "检查更新…",
		UpdateCurrentTitle:   "Qiao 已是最新版本",
		UpdateCurrentBody:    "当前版本 %s。",
		UpdateReadyTitle:     "Qiao %s 已下载好",
		UpdateReadyBody:      "重启 Qiao 就是新版：点托盘或左下角菜单里的「重启以更新」。",
		UpdateFailedTitle:    "检查更新没有成功",
		UpdateFailedBody:     "连不上更新服务器，请检查网络后再试。",
		UpdateDevBuild:       "开发版不检查更新",
		ReplaceRunningTitle:  "更新 Qiao",
		ReplaceRunningBody:   "Qiao%s 正在运行。\n\n要装上新版%s，得先退出正在运行的 Qiao，进行中的对话会中断。\n\n点「是」退出旧版并更新，装好后自动打开新版；点「否」先不更新。",
		ReplaceRunningFailed: "新版没有装上，打开的还是原来的 Qiao。可以稍后再双击安装包试一次。（%v）",
		InstallReasons: map[string]string{
			installBadPath:  "这个位置用不了，换一个文件夹",
			installNetwork:  "不能装在网络盘上，换一个本机的文件夹",
			installSystem:   "不能装在系统文件夹里，换一个文件夹",
			installData:     "这里放的是 Qiao 的数据，换一个文件夹",
			installNotEmpty: "里面的 Qiao 文件夹已有别的文件，换一个文件夹",
			installSpace:    "这个盘剩余空间不足 1.5 GB，换一个盘",
			installWrite:    "这个文件夹没有写入权限，换一个文件夹",
		},
		InstallFailed:          "没有装上：%v",
		UninstallRunning:       "Qiao 没能退出，请先在托盘里退出 Qiao 再试",
		UninstallFailed:        "没有卸载干净：%v",
		UninstallTitle:         "卸载 Qiao",
		UninstallFallbackBody:  "卸载 Qiao？聊天记录和登录信息会保留。",
		WebView2AskTitle:       "需要先安装 WebView2",
		WebView2AskBody:        "Qiao 的界面靠微软的 WebView2 组件显示，这台电脑上还没有。安装要联网，一般一两分钟，装好后 Qiao 会自动打开。",
		WebView2AskPlain:       "Qiao 的界面靠微软的 WebView2 组件显示，这台电脑上还没有。\n\n点「是」安装（要联网，一般一两分钟），装好后 Qiao 会自动打开；点「否」退出。",
		WebView2Install:        "安装",
		WebView2Quit:           "退出",
		WebView2Installing:     "正在安装 WebView2…",
		WebView2InstallingBody: "装好后 Qiao 会自动打开。",
		WebView2Cancel:         "取消",
		WebView2FailedTitle:    "WebView2 没有装上",
		WebView2FailedBody:     "可能是网络不通，或被安全软件拦下了。可以在浏览器里下载微软的 WebView2 安装程序，自己运行安装。",
		WebView2FailedPlain:    "WebView2 没有装上，可能是网络不通，或被安全软件拦下了。\n\n点「是」在浏览器里下载微软的 WebView2 安装程序，自己运行安装；点「否」退出。",
		WebView2Download:       "在浏览器里下载",
		WebView2WaitTitle:      "等待安装 WebView2",
		WebView2WaitBody:       "运行浏览器下载的 MicrosoftEdgeWebview2Setup.exe，装好后 Qiao 会自动打开。",
		WebView2OpenFailed:     "没能打开浏览器。请在浏览器里打开下面的地址，下载并运行安装程序，装好后 Qiao 会自动打开。\n\n%s",
	}
	uiEN = uiText{
		Downloading:          "Downloading…",
		Installing:           "Installing…",
		SelectingSource:      "Choosing a download source…",
		InstallingClient:     "Installing the client…",
		RestoringBackup:      "Restoring from the backup…",
		ImportingContent:     "Bringing your personal workspace's content into the team…",
		InstallingAgent:      "Installing the Agent component…",
		InstallingOffice:     "Installing the Office component…",
		InstallingBrowser:    "Installing the browser component…",
		DownloadingAgent:     "Downloading the Agent component…",
		DownloadingOffice:    "Downloading the Office component…",
		DownloadingBrowser:   "Downloading the browser component…",
		UpdatingRuntime:      "Updating runtime to %s…",
		OfferApp:             "A new client version is available. The app will restart after updating.",
		OfferBoth:            "The client and runtime will be updated together.",
		OfferDSH:             "A new runtime version is available. Qiao will restart after updating.",
		UpdateNow:            "Update now",
		Client:               "Client",
		Runtime:              "Runtime",
		NPMMissing:           "npm was not found; cannot update global dsh",
		NPMFailed:            "npm i -g failed: %s",
		DisableRestart:       "Disable and restart",
		RecoverFail:          "Qiao failed to load plugins",
		ShowWindow:           "Show Qiao",
		QuitApp:              "Quit Qiao",
		RestartToUpdate:      "Restart to update to %s",
		UpdateOpenedImage:    "Qiao could not replace itself, so the new installer is open: drag Qiao into Applications to replace the old one.",
		UpdateInstallFailed:  "The update was not installed. Qiao is still the version you had and works as before. Try Restart to update again later, or download the installer from GitHub. (%v)",
		CheckForUpdates:      "Check for Updates…",
		UpdateCurrentTitle:   "Qiao is up to date",
		UpdateCurrentBody:    "You're on version %s.",
		UpdateReadyTitle:     "Qiao %s is downloaded",
		UpdateReadyBody:      "Restart Qiao to use it: pick \"Restart to update\" in the tray or the menu at the bottom left.",
		UpdateFailedTitle:    "Couldn't check for updates",
		UpdateFailedBody:     "The update server can't be reached. Check your connection and try again.",
		UpdateDevBuild:       "Development builds don't check for updates",
		ReplaceRunningTitle:  "Update Qiao",
		ReplaceRunningBody:   "Qiao%s is running.\n\nTo install the new version%s, the running Qiao has to quit first. Conversations in progress will stop.\n\nChoose Yes to quit it and update; the new version opens when it's done. Choose No to keep the current one for now.",
		ReplaceRunningFailed: "The new version was not installed; Qiao opens as the version you had. Try the installer again later. (%v)",
		InstallReasons: map[string]string{
			installBadPath:  "This location can't be used; pick another folder",
			installNetwork:  "Can't install on a network drive; pick a folder on this computer",
			installSystem:   "Can't install in a system folder; pick another folder",
			installData:     "This is where Qiao keeps its data; pick another folder",
			installNotEmpty: "The Qiao folder there already has other files; pick another folder",
			installSpace:    "Less than 1.5 GB free on this drive; pick another drive",
			installWrite:    "This folder can't be written to; pick another folder",
		},
		InstallFailed:          "Not installed: %v",
		UninstallRunning:       "Qiao could not be closed. Quit it from the tray and try again",
		UninstallFailed:        "Not fully uninstalled: %v",
		UninstallTitle:         "Uninstall Qiao",
		UninstallFallbackBody:  "Uninstall Qiao? Your chats and sign-in are kept.",
		WebView2AskTitle:       "WebView2 is needed first",
		WebView2AskBody:        "Qiao draws its window with Microsoft's WebView2 component, which this computer doesn't have yet. Installing it needs the internet and usually takes a minute or two. Qiao opens when it's done.",
		WebView2AskPlain:       "Qiao draws its window with Microsoft's WebView2 component, which this computer doesn't have yet.\n\nChoose Yes to install it (needs the internet, usually a minute or two); Qiao opens when it's done. Choose No to quit.",
		WebView2Install:        "Install",
		WebView2Quit:           "Quit",
		WebView2Installing:     "Installing WebView2…",
		WebView2InstallingBody: "Qiao opens when it's done.",
		WebView2Cancel:         "Cancel",
		WebView2FailedTitle:    "WebView2 was not installed",
		WebView2FailedBody:     "The network may be down, or security software blocked it. You can download Microsoft's WebView2 installer in your browser and run it yourself.",
		WebView2FailedPlain:    "WebView2 was not installed. The network may be down, or security software blocked it.\n\nChoose Yes to download Microsoft's WebView2 installer in your browser and run it yourself. Choose No to quit.",
		WebView2Download:       "Download in browser",
		WebView2WaitTitle:      "Waiting for WebView2",
		WebView2WaitBody:       "Run MicrosoftEdgeWebview2Setup.exe from your browser's downloads. Qiao opens when it's installed.",
		WebView2OpenFailed:     "Your browser could not be opened. Open the address below in a browser, download and run the installer; Qiao opens when it's installed.\n\n%s",
	}
)

func currentUI() uiText {
	if loadStartupLocale() == localeEN {
		return uiEN
	}
	return uiZH
}
