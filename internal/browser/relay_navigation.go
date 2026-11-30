package browser

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/html"
	"golang.org/x/net/publicsuffix"
)

// FrameNavigation is a navigation offered by the relay rather than by upstream JavaScript.
type FrameNavigation struct {
	Address     string `json:"address"`
	Interactive bool   `json:"interactive,omitempty"`
}

type frameTicket struct {
	FrameNavigation
	Activation bool
	Expires    int64
}

func (r *relay) signFrameTicket(ticket frameTicket) string {
	body, _ := json.Marshal(ticket)
	mac := hmac.New(sha256.New, []byte(r.navigationKey))
	mac.Write(body)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(body))
}

func (m *Relays) ResolveFrameNavigation(source, token string, activated bool) (FrameNavigation, bool) {
	m.mu.Lock()
	var key string
	for _, route := range m.routes {
		if route.origin == source {
			key = route.navigationKey
			break
		}
	}
	m.mu.Unlock()
	data, err := base64.RawURLEncoding.DecodeString(token)
	if key == "" || err != nil || len(data) <= sha256.Size {
		return FrameNavigation{}, false
	}
	body, signature := data[:len(data)-sha256.Size], data[len(data)-sha256.Size:]
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write(body)
	var ticket frameTicket
	if !hmac.Equal(signature, mac.Sum(nil)) || json.Unmarshal(body, &ticket) != nil ||
		time.Now().Unix() >= ticket.Expires || (ticket.Activation && !activated) {
		return FrameNavigation{}, false
	}
	return ticket.FrameNavigation, true
}

// Only the apex/www canonical pair is followed without a click. Other cross-origin hops can
// reach different services using the owner's network access, so they need an explicit action.
func isCanonicalRedirect(source, destination *url.URL) bool {
	if source.Scheme != "https" || destination.Scheme != "https" || originPort(source) != "443" || originPort(destination) != "443" {
		return false
	}
	from, to := strings.ToLower(source.Hostname()), strings.ToLower(destination.Hostname())
	domain, err := publicsuffix.EffectiveTLDPlusOne(from)
	if err != nil {
		return false
	}
	_, icann := publicsuffix.PublicSuffix(domain)
	return icann && ((from == domain && to == "www."+domain) || (to == domain && from == "www."+domain))
}

func (r *relay) interceptFrameRedirect(response *http.Response, parent string, upstream, destination *url.URL) bool {
	switch response.StatusCode {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther, http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
	default:
		return false
	}
	var ticket frameTicket
	label := "This redirect can't be opened in HTML mode."
	if response.Request.Method == http.MethodGet && (destination.Scheme == "http" || destination.Scheme == "https") {
		if next, err := address(destination.String()); err == nil && safePath(requestPath(destination)) {
			ticket = frameTicket{FrameNavigation: FrameNavigation{Address: next}, Activation: !isCanonicalRedirect(upstream, destination)}
			label = "Continue to " + destination.Host
		}
	}
	response.StatusCode, response.Status = http.StatusOK, "200 OK"
	r.setFrameHandoff(response, parent, "Website redirect", label, ticket)
	return true
}

func (r *relay) offerFrameFallback(response *http.Response, parent string) bool {
	if response.StatusCode != http.StatusBadRequest || response.Request.Method != http.MethodGet {
		return false
	}
	if kind, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type")); kind != "text/html" {
		return false
	}
	r.setFrameHandoff(response, parent, "This page couldn’t open in HTML mode", "Open in server-rendered view", frameTicket{
		FrameNavigation: FrameNavigation{Address: response.Request.URL.String(), Interactive: true}, Activation: true,
	})
	return true
}

func (r *relay) setFrameHandoff(response *http.Response, parent, title, label string, ticket frameTicket) {
	_ = response.Body.Close()
	body := `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>` +
		html.EscapeString(title) + `</title><main><h1>` + html.EscapeString(title) + `</h1>`
	switch {
	case ticket.Address == "" || !ticket.Activation:
		body += `<p>` + html.EscapeString(label) + `</p>`
	default:
		body += `<button type="button">` + html.EscapeString(label) + `</button>`
	}
	if ticket.Address != "" {
		ticket.Expires = time.Now().Add(15 * time.Minute).Unix()
		body += `<script src="` + html.EscapeString(r.origin+interceptorPath) + `" data-parent="` + html.EscapeString(parent) +
			`" data-navigation="` + r.signFrameTicket(ticket) + `"></script>`
	}
	response.Header = http.Header{
		"Content-Type":            {"text/html; charset=utf-8"},
		"Content-Security-Policy": {"default-src 'none'; script-src 'self'; frame-ancestors " + parent},
	}
	setHTMLBody(response, []byte(body+`</main>`))
}
