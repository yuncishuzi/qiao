package app

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

// System notifications for the page: dsh-qiao-notify (Agent mode sessions) and
// dsh-qiao-bot (assistants) post `qiao:notify:{json}` when something waits for
// the user and the window is not in front. Clicking one brings the window
// forward and hands the payload's target back to the page as the DOM event
// `qiao:notification-click`, which opens that session or assistant.
const (
	notifyPrefix           = "qiao:notify:"
	notifyEvent            = "qiao:notify"
	notificationClickEvent = "qiao:notification-click"
	// Keeps a runaway page from flooding the notification center.
	notifyTitleMax = 120
	notifyBodyMax  = 300
)

// notifyRequest is what the page posts; target is opaque to the shell.
type notifyRequest struct {
	ID     string          `json:"id"`
	Title  string          `json:"title"`
	Body   string          `json:"body"`
	Target json.RawMessage `json:"target,omitempty"`
}

func parseNotifyMessage(message string) (notifyRequest, bool) {
	if !strings.HasPrefix(message, notifyPrefix) {
		return notifyRequest{}, false
	}
	var req notifyRequest
	if err := json.Unmarshal([]byte(strings.TrimPrefix(message, notifyPrefix)), &req); err != nil {
		log.Printf("notify: bad message: %v", err)
		return notifyRequest{}, true
	}
	req.Title = clip(strings.TrimSpace(req.Title), notifyTitleMax)
	req.Body = clip(strings.TrimSpace(req.Body), notifyBodyMax)
	return req, true
}

func clip(text string, max int) string {
	runes := []rune(text)
	if len(runes) <= max {
		return text
	}
	return string(runes[:max-1]) + "…"
}

// notifier wraps Wails' notification service: authorization is asked once,
// on the first notification, so the system prompt appears when it means
// something rather than at launch. It is also the service Wails starts: on
// macOS the inner service refuses to start without a bundle identifier (an
// unbundled dev build), and a failed service must not keep Qiao from
// starting, so the failure is logged and notifications stay off.
type notifier struct {
	service *notifications.NotificationService
	started bool
	once    sync.Once
	allowed bool
}

func newNotifier() *notifier {
	return &notifier{service: notifications.New()}
}

// ServiceStartup starts the inner service; a failure only turns notifications off.
func (n *notifier) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	if err := n.service.ServiceStartup(ctx, options); err != nil {
		log.Printf("notify: off: %v", err)
		return nil
	}
	n.started = true
	return nil
}

// ServiceShutdown stops the inner service if it started.
func (n *notifier) ServiceShutdown() error {
	if !n.started {
		return nil
	}
	return n.service.ServiceShutdown()
}

func (n *notifier) send(req notifyRequest) {
	if req.Title == "" || !n.started {
		return
	}
	n.once.Do(func() {
		ok, err := n.service.CheckNotificationAuthorization()
		if err == nil && !ok {
			ok, err = n.service.RequestNotificationAuthorization()
		}
		if err != nil {
			log.Printf("notify: authorization: %v", err)
		}
		n.allowed = ok
	})
	if !n.allowed {
		return
	}
	data := map[string]interface{}{}
	if len(req.Target) > 0 {
		data["target"] = string(req.Target)
	}
	if err := n.service.SendNotification(notifications.NotificationOptions{ID: req.ID, Title: req.Title, Body: req.Body, Data: data}); err != nil {
		log.Printf("notify: send: %v", err)
	}
}

// clickScript dispatches the clicked notification's target to the page.
func clickScript(target string) string {
	detail := "null"
	if json.Valid([]byte(target)) {
		detail = target
	}
	return `window.dispatchEvent(new CustomEvent("qiao:notification-click",{detail:` + detail + `}))`
}

// wireNotifications sends what the page asks for and brings the window
// forward on a click, handing the target to the page.
func wireNotifications(app *application.App, ui *shellWindows, n *notifier) {
	app.Event.On(notifyEvent, func(e *application.CustomEvent) {
		if req, ok := e.Data.(notifyRequest); ok {
			go n.send(req)
		}
	})
	n.service.OnNotificationResponse(func(result notifications.NotificationResult) {
		if result.Error != nil {
			return
		}
		target, _ := result.Response.UserInfo["target"].(string)
		app.Event.Emit(notificationClickEvent, target)
	})
	app.Event.On(notificationClickEvent, func(e *application.CustomEvent) {
		// A notification sent while Qiao sat in the tray since a login
		// launch: clicking it is the user opening Qiao.
		ui.leaveBackground()
		win := ui.current()
		if win == nil {
			return
		}
		win.Show()
		win.Restore()
		win.Focus()
		target, _ := e.Data.(string)
		win.ExecJS(clickScript(target))
	})
}
