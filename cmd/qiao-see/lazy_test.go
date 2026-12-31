package main

import (
	"os"
	"path/filepath"
	"testing"
)

// 识字模型第一次真正识字时才加载：起进程、列窗口不碰运行库和模型；加载不成的记下来，之后直接回同一个错。
func TestEnginesLoadLazily(t *testing.T) {
	dir := t.TempDir()
	ortPath := filepath.Join(dir, "没有这个运行库")
	es, err := openEngines(ortPath, dir, 2, detDefault, true)
	if err != nil {
		t.Fatalf("openEngines 只查参数，不该去开运行库：%v", err)
	}
	if es.o != nil || len(es.loaded) != 0 {
		t.Fatal("还没识字就加载了")
	}
	_, err1 := es.get("tiny")
	if err1 == nil {
		t.Fatal("运行库不存在，第一次识字该报错")
	}
	// 之后放上同名文件也不再重试（记下的错直接回）
	if err := os.WriteFile(ortPath, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err2 := es.get("tiny")
	if err2 == nil || err2.Error() != err1.Error() {
		t.Fatalf("第二次该回同一个错：%v / %v", err1, err2)
	}
	if _, err := es.get("huge"); err == nil {
		t.Fatal("没有的大小该报错")
	}
	if _, err := openEngines("", dir, 2, detDefault, true); err == nil {
		t.Fatal("没给 -ort 该报错")
	}
}
