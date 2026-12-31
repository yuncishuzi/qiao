package browserhub

import (
	"strings"
	"testing"
)

func TestUploadMissTextNamesWhatShowedUp(t *testing.T) {
	before := []pageNote{{Text: "上传包"}, {Text: "支持APP格式，大小在4 GB以内"}, {Text: "本网站使用 Cookie 功能"}}
	after := append(before, pageNote{Text: "取消"}, pageNote{Text: "请先选择使用场景", Alert: true})
	got := uploadMissText(before, after)
	// The hint that showed up comes first, then the other new line.
	if !strings.Contains(got, "点完页面上出现了：「请先选择使用场景」「取消」") {
		t.Fatalf("new lines missing or out of order: %s", got)
	}
	if strings.Contains(got, "Cookie") {
		t.Fatalf("a line that was there before is not news: %s", got)
	}
}

func TestUploadMissTextFallsBackToHintsAlreadyThere(t *testing.T) {
	notes := []pageNote{{Text: "上传包"}, {Text: "请先选择使用场景", Alert: true}}
	got := uploadMissText(notes, notes)
	if !strings.Contains(got, "页面上的提示：「请先选择使用场景」") {
		t.Fatalf("hint already on the page not named: %s", got)
	}
}

func TestUploadMissTextWithNothingToSay(t *testing.T) {
	got := uploadMissText(nil, nil)
	if !strings.Contains(got, "browser_tab_screenshot") || !strings.HasPrefix(got, "点了，但页面没有打开选文件") {
		t.Fatalf("plain miss text: %s", got)
	}
}

func TestUploadMissTextKeepsAtMostThreeLines(t *testing.T) {
	after := []pageNote{{Text: "a"}, {Text: "b"}, {Text: "c"}, {Text: "d"}}
	if got := uploadMissText(nil, after); strings.Contains(got, "「d」") {
		t.Fatalf("more than three lines: %s", got)
	}
}
