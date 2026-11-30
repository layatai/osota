package browser

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

const interceptorPath = "/.osota-browser/intercept.js"
const maxRelayHTML = 4 << 20

//go:embed relay_intercept.js
var relayInterceptor string

func isDocumentRequest(r *http.Request) bool {
	destination := r.Header.Get("Sec-Fetch-Dest")
	if destination != "" {
		return destination == "iframe" || destination == "document"
	}
	return strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/html")
}

func interceptFrameRedirect(response *http.Response, relayOrigin string, parent, upstream, destination *url.URL) bool {
	switch response.StatusCode {
	case http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther, http.StatusTemporaryRedirect, http.StatusPermanentRedirect:
	default:
		return false
	}
	_ = response.Body.Close()
	body := `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Website redirect</title><main><h1>This site redirects to another address</h1>`
	if (destination.Scheme == "http" || destination.Scheme == "https") && destination.Hostname() != "" && destination.User == nil {
		body += `<p><a href="` + html.EscapeString(destination.String()) + `">Continue to ` +
			html.EscapeString(destination.Host) + `</a></p>`
	}
	body += `</main>`
	response.Header = http.Header{
		"Content-Type":            {"text/html; charset=utf-8"},
		"Content-Security-Policy": {"default-src 'none'; script-src 'self'"},
	}
	response.StatusCode, response.Status = http.StatusOK, "200 OK"
	setHTMLBody(response, interceptMarkup([]byte(body), relayOrigin, parent.String(), upstream, nil))
	return true
}

func interceptHTMLResponse(response *http.Response, relayOrigin string, parent, upstream *url.URL, overrideFrame bool, dependencies map[string]string) error {
	request := response.Request
	if request == nil || request.Method == http.MethodHead ||
		!isDocumentRequest(request) || response.StatusCode < 200 || response.StatusCode == http.StatusNoContent ||
		(response.StatusCode >= 300 && response.StatusCode < 400) {
		return nil
	}
	if request.Header.Get("Sec-Fetch-Dest") == "iframe" {
		if overrideFrame {
			// A link in the iframe can initiate a same-origin request inside Osota's frame.
			patchFrameAncestors(response.Header, parent.String())
		} else if request.Header.Get("Sec-Fetch-Site") != "same-origin" && frameBlocked(response.Header, parent) {
			_ = response.Body.Close()
			body := []byte(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Embedding blocked</title><main><h1>This site blocks embedding</h1><p>Open this page in Chrome or choose Interactive in the Browser toolbar.</p></main>`)
			response.Header = http.Header{"Content-Type": {"text/html; charset=utf-8"}, "Content-Security-Policy": {"default-src 'none'"}}
			response.StatusCode, response.Status = http.StatusForbidden, "403 Forbidden"
			setHTMLBody(response, body)
			return nil
		}
	}

	kind, params, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	encoding := response.Header.Get("Content-Encoding")
	charset := strings.ToLower(params["charset"])
	if err != nil || kind != "text/html" || (encoding != "" && !strings.EqualFold(encoding, "identity")) ||
		(charset != "" && charset != "utf-8" && charset != "us-ascii") || response.ContentLength > maxRelayHTML {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxRelayHTML+1))
	if err != nil {
		return err
	}
	if len(raw) > maxRelayHTML || !utf8.Valid(raw) {
		response.Body = &prefixedBody{Reader: io.MultiReader(bytes.NewReader(raw), response.Body), Closer: response.Body}
		return nil
	}
	_ = response.Body.Close()
	if len(dependencies) != 0 {
		rewriteDependencyCSP(response.Header, dependencies)
	}
	setHTMLBody(response, interceptMarkup(raw, relayOrigin, parent.String(), upstream, dependencies))
	return nil
}

type prefixedBody struct {
	io.Reader
	io.Closer
}

func setHTMLBody(response *http.Response, body []byte) {
	response.Body = io.NopCloser(bytes.NewReader(body))
	response.ContentLength = int64(len(body))
	response.TransferEncoding = nil
	response.Header.Set("Content-Length", strconv.Itoa(len(body)))
	for _, name := range []string{"ETag", "Last-Modified", "Content-MD5", "Content-Digest", "Digest"} {
		response.Header.Del(name)
	}
}

// Only replace framing failures that can be established without changing an upstream policy.
func frameBlocked(headers http.Header, parent *url.URL) bool {
	hasAncestors := false
	for _, header := range headers.Values("Content-Security-Policy") {
		for policy := range strings.SplitSeq(header, ",") {
			for directive := range strings.SplitSeq(policy, ";") {
				fields := strings.Fields(directive)
				if len(fields) == 0 || !strings.EqualFold(fields[0], "frame-ancestors") {
					continue
				}
				hasAncestors = true
				possible := false
				for _, source := range fields[1:] {
					if couldFrame(source, parent) {
						possible = true
						break
					}
				}
				if !possible {
					return true
				}
				break
			}
		}
	}
	if !hasAncestors {
		for _, header := range headers.Values("X-Frame-Options") {
			for option := range strings.SplitSeq(header, ",") {
				switch strings.ToUpper(strings.TrimSpace(option)) {
				case "DENY", "SAMEORIGIN":
					return true
				}
			}
		}
	}
	return false
}

func couldFrame(source string, parent *url.URL) bool {
	switch strings.ToLower(source) {
	case "'none'", "'self'":
		return false
	}
	u, err := url.Parse(source)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return true
	}
	expected := strings.ToLower(parent.Hostname())
	host := strings.ToLower(u.Hostname())
	return host == "*" || host == expected ||
		(strings.HasPrefix(host, "*.") && strings.HasSuffix(expected, host[1:]))
}

var srcsetURLs = regexp.MustCompile(`(^|,\s*)((?:https?:)?//[^\s,]+)`)

func interceptMarkup(source []byte, relayOrigin, parent string, upstream *url.URL, dependencies map[string]string) []byte {
	z := html.NewTokenizer(bytes.NewReader(source))
	z.SetMaxBuf(maxRelayHTML)
	var body bytes.Buffer
	insertion := 0
	inHead := true
	for {
		kind := z.Next()
		if kind == html.ErrorToken {
			if z.Err() != io.EOF {
				return source
			}
			break
		}
		raw := string(z.Raw())
		changed := false
		if kind == html.DoctypeToken {
			insertion = body.Len() + len(raw)
		}
		if kind == html.StartTagToken || kind == html.SelfClosingTagToken {
			token := z.Token()
			if token.Data == "body" {
				inHead = false
			}
			if inHead && (token.Data == "html" || token.Data == "head") {
				insertion = body.Len() + len(raw)
			}
			metaPolicy := false
			for _, attr := range token.Attr {
				if token.Data == "meta" && inHead && attr.Key == "http-equiv" &&
					strings.EqualFold(strings.TrimSpace(attr.Val), "Content-Security-Policy") {
					metaPolicy = true
					break
				}
			}
			for i := range token.Attr {
				attr := &token.Attr[i]
				mapped := attr.Val
				targets := dependencies
				switch token.Data {
				case "a", "form", "button", "iframe", "frame", "object", "embed", "base":
					targets = nil
				}
				switch attr.Key {
				case "src", "href", "action", "formaction", "poster", "data-src":
					mapped = relayAttribute(attr.Val, relayOrigin, upstream, targets)
				case "srcset", "data-srcset":
					if !strings.Contains(strings.ToLower(attr.Val), "data:") {
						mapped = srcsetURLs.ReplaceAllStringFunc(attr.Val, func(match string) string {
							fields := srcsetURLs.FindStringSubmatch(match)
							return fields[1] + relayAttribute(fields[2], relayOrigin, upstream, targets)
						})
					}
				case "content":
					if metaPolicy && len(dependencies) != 0 {
						policy := http.Header{"Content-Security-Policy": {attr.Val}}
						rewriteDependencyCSP(policy, dependencies)
						mapped = policy.Get("Content-Security-Policy")
					}
				}
				if mapped != attr.Val {
					attr.Val, changed = mapped, true
				}
			}
			if changed {
				raw = token.String()
			}
			if metaPolicy {
				insertion = body.Len() + len(raw)
			}
		} else if kind == html.EndTagToken {
			if name, _ := z.TagName(); string(name) == "head" {
				inHead = false
			}
		}
		body.WriteString(raw)
	}
	targets, _ := json.Marshal(dependencies)
	script := `<script src="` + html.EscapeString(relayOrigin+interceptorPath) + `" data-upstream="` +
		html.EscapeString(upstream.String()) + `" data-parent="` + html.EscapeString(parent) +
		`" data-dependencies="` + html.EscapeString(string(targets)) + `"></script>`
	var output bytes.Buffer
	output.Grow(body.Len() + len(script))
	output.Write(body.Bytes()[:insertion])
	output.WriteString(script)
	output.Write(body.Bytes()[insertion:])
	return output.Bytes()
}

func relayAttribute(value, relayOrigin string, upstream *url.URL, dependencies map[string]string) string {
	ref, err := url.Parse(strings.TrimSpace(value))
	if err != nil || ref.Host == "" || ref.User != nil {
		return value
	}
	target := upstream.ResolveReference(ref)
	key := frameOriginKey(target)
	if key == frameOriginKey(upstream) {
		return relayOrigin + requestPath(target)
	}
	if mapped := dependencies[key]; mapped != "" {
		return mapped + requestPath(target)
	}
	return value
}

func originPort(value *url.URL) string {
	if port := value.Port(); port != "" {
		return port
	}
	if value.Scheme == "https" {
		return "443"
	}
	return "80"
}
