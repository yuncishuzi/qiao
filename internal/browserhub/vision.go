package browserhub

// Reading the screen with a vision model, for when the tab's own text
// recognition cannot read Chinese (Windows without the Chinese OCR
// language, browser_windows_ocr.go): the hub sends the screenshot to the
// cheapest model on the gateway that takes images and asks for the text
// lines and their boxes. Only then: a model call is slower and costs
// credits, and the picture leaves the computer.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strings"
)

const visionOCRPrompt = "这是一张网页截图。把图里能看到的每一行文字按从上到下、从左到右列出来，" +
	"每行给出文字原样和它在图上的位置。位置用 0 到 1000 的相对坐标：[左, 上, 右, 下]，" +
	"图的左上角是 [0, 0]，右下角是 [1000, 1000]。只输出 JSON 数组，不要别的文字，形如：" +
	`[{"text":"登录","box":[120,40,180,62]}]`

var visionJSONArray = regexp.MustCompile(`(?s)\[.*\]`)

// parseVisionBoxes reads the model's answer into boxes in viewport CSS
// pixels: the 0–1000 coordinates scaled to the view's size. Lines with no
// text or a box that makes no sense are skipped.
func parseVisionBoxes(content string, viewW, viewH float64) ([]ocrBox, error) {
	raw := visionJSONArray.FindString(content)
	if raw == "" {
		return nil, errors.New("识图模型没有给出文字列表")
	}
	var lines []struct {
		Text string    `json:"text"`
		Box  []float64 `json:"box"`
	}
	if err := json.Unmarshal([]byte(raw), &lines); err != nil {
		return nil, fmt.Errorf("识图模型的回答读不了：%w", err)
	}
	var boxes []ocrBox
	for _, l := range lines {
		text := strings.TrimSpace(l.Text)
		if text == "" || len(l.Box) != 4 {
			continue
		}
		x0, y0, x1, y1 := l.Box[0], l.Box[1], l.Box[2], l.Box[3]
		if x1 < x0 {
			x0, x1 = x1, x0
		}
		if y1 < y0 {
			y0, y1 = y1, y0
		}
		x0, y0 = math.Max(0, x0), math.Max(0, y0)
		x1, y1 = math.Min(1000, x1), math.Min(1000, y1)
		if x1-x0 < 1 || y1-y0 < 1 {
			continue
		}
		boxes = append(boxes, ocrBox{
			Text: text,
			X:    x0 / 1000 * viewW, Y: y0 / 1000 * viewH,
			W: (x1 - x0) / 1000 * viewW, H: (y1 - y0) / 1000 * viewH,
			// Below the local recognizers': matchBox prefers them on a tie.
			Confidence: 0.6,
		})
	}
	return boxes, nil
}

// visionClient calls the gateway's chat completions; base and token are
// the signed-in session's (tests point them at a fake).
type visionClient struct {
	base, token string
	http        *http.Client
}

var errNoVisionModel = errors.New("网关上没有能看图的模型")

// read asks model for the text lines of a JPEG (base64) of a view of
// viewW×viewH CSS pixels.
func (c visionClient) read(ctx context.Context, model, jpegBase64 string, viewW, viewH float64) ([]ocrBox, error) {
	body, _ := json.Marshal(map[string]any{
		"model": model,
		"messages": []any{map[string]any{
			"role": "user",
			"content": []any{
				map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/jpeg;base64," + jpegBase64}},
				map[string]any{"type": "text", "text": visionOCRPrompt},
			},
		}},
		"temperature": 0,
		"max_tokens":  4000,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.base, "/")+"/v1/chat/completions", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("识图模型调用失败：%s", resp.Status)
	}
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(b, &out); err != nil || len(out.Choices) == 0 {
		return nil, errors.New("识图模型没有回答")
	}
	return parseVisionBoxes(out.Choices[0].Message.Content, viewW, viewH)
}
