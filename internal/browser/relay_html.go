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

func interceptHTMLResponse(response *http.Response, relayOrigin string, parent, upstream *url.URL, dependencies map[string]string) error {
	request := response.Request
	if request == nil || request.Method == http.MethodHead ||
		!isDocumentRequest(request) || response.StatusCode < 200 || response.StatusCode == http.StatusNoContent ||
		(response.StatusCode >= 300 && response.StatusCode < 400) {
		return nil
	}
	if request.Header.Get("Sec-Fetch-Dest") == "iframe" {
		patchFrameAncestors(response.Header, parent.String())
		response.Header.Del("X-Frame-Options")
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

func patchFrameAncestors(headers http.Header, parent string) {
	const name = "Content-Security-Policy"
	values := headers.Values(name)
	found := false
	for i, value := range values {
		policies := strings.Split(value, ",")
		for j, policy := range policies {
			directives := strings.Split(policy, ";")
			for k, directive := range directives {
				fields := strings.Fields(directive)
				if len(fields) > 0 && strings.EqualFold(fields[0], "frame-ancestors") {
					leading := directive[:len(directive)-len(strings.TrimLeft(directive, " \t"))]
					directives[k] = leading + "frame-ancestors " + parent
					found = true
				}
			}
			policies[j] = strings.Join(directives, ";")
		}
		values[i] = strings.Join(policies, ",")
	}
	if !found {
		headers.Add(name, "frame-ancestors "+parent)
	}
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
