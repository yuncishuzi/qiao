package main

import (
	"encoding/json"
	"errors"
	"testing"
)

type fakeAsk struct {
	granted, asked bool
	err            error
}

func (f fakeAsk) ask() (bool, bool, error) { return f.granted, f.asked, f.err }

func TestHandleAsk(t *testing.T) {
	line := []byte(`{"id": 9, "op": "ask-capture"}`)
	cases := []struct {
		a    fakeAsk
		want string
	}{
		{fakeAsk{granted: true}, `{"asked":false,"granted":true,"id":9,"ok":true}`},
		{fakeAsk{asked: true}, `{"asked":true,"granted":false,"id":9,"ok":true}`},
		{fakeAsk{err: errUnsupported}, `{"code":"unsupported","error":"这台电脑还不支持","id":9,"ok":false}`},
		{fakeAsk{err: errors.New("坏了")}, `{"code":"error","error":"坏了","id":9,"ok":false}`},
	}
	for i, c := range cases {
		out := handleAsk(line, c.a)
		delete(out, "ms")
		b, _ := json.Marshal(out)
		if string(b) != c.want {
			t.Errorf("%d: %s，要 %s", i, b, c.want)
		}
	}
}
