package browser

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// SetHTMLProxyDependencies configures the exact API and asset origins available to each HTML-mode site.
func (m *Relays) SetHTMLProxyDependencies(value string) error {
	var entries map[string][]string
	if strings.TrimSpace(value) != "" {
		if err := json.Unmarshal([]byte(value), &entries); err != nil {
			return fmt.Errorf("Browser proxy dependencies must be a JSON object of origins mapped to lists of origins")
		}
	}
	configured := make(map[string][]*url.URL)
	for src, list := range entries {
		root, err := exactOrigin(src)
		if err != nil {
			return fmt.Errorf("Browser proxy site: %w", err)
		}
		key := frameOriginKey(root)
		if _, exists := configured[key]; exists {
			return fmt.Errorf("duplicate Browser proxy site %s", key)
		}
		seen := map[string]bool{key: true}
		var targets []*url.URL
		for _, value := range list {
			target, err := exactOrigin(value)
			if err != nil {
				return fmt.Errorf("Browser proxy dependency for %s: %w", key, err)
			}
			targetKey := frameOriginKey(target)
			if !seen[targetKey] {
				seen[targetKey] = true
				targets = append(targets, target)
			}
		}
		if len(targets) >= maxRoutes {
			return fmt.Errorf("Browser proxy site %s exceeds the relay capacity", key)
		}
		configured[key] = targets
	}
	m.mu.Lock()
	m.dependencies = configured
	m.mu.Unlock()
	return nil
}

func dependencyOriginAllowed(r *http.Request, parent string) bool {
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "frame", "object", "embed":
		return false
	}
	if isDocumentRequest(r) {
		return false
	}
	origin := r.Header.Get("Origin")
	return origin == parent || (origin == "" && r.Header.Get("Sec-Fetch-Site") != "cross-site" &&
		(r.Method == http.MethodGet || r.Method == http.MethodHead))
}

func upstreamOrigin(target *url.URL) string {
	key := frameOriginKey(target)
	if target.Scheme == "https" && originPort(target) == "443" {
		return strings.TrimSuffix(key, ":443")
	}
	if target.Scheme == "http" && originPort(target) == "80" {
		return strings.TrimSuffix(key, ":80")
	}
	return key
}

func rewriteDependencyCSP(headers http.Header, targets map[string]string) {
	for _, name := range []string{"Content-Security-Policy", "Content-Security-Policy-Report-Only"} {
		values := headers.Values(name)
		for i, value := range values {
			policies := strings.Split(value, ",")
			for j, policy := range policies {
				directives := strings.Split(policy, ";")
				for k, directive := range directives {
					directives[k] = rewriteDependencyCSPDirective(directive, targets)
				}
				policies[j] = strings.Join(directives, ";")
			}
			values[i] = strings.Join(policies, ",")
		}
	}
}

func rewriteDependencyCSPDirective(directive string, targets map[string]string) string {
	fields := strings.Fields(directive)
	if len(fields) < 2 {
		return directive
	}
	switch strings.ToLower(fields[0]) {
	case "default-src", "connect-src", "img-src", "script-src", "script-src-elem", "style-src", "style-src-elem", "font-src", "media-src":
	default:
		return directive
	}
	changed := false
	for i, value := range fields[1:] {
		source, err := url.Parse(value)
		if err != nil || (source.Scheme != "https" && source.Scheme != "http" && source.Scheme != "ws" && source.Scheme != "wss") ||
			source.Host == "" || source.User != nil || source.RawQuery != "" || source.Fragment != "" {
			continue
		}
		websocket := source.Scheme == "ws" || source.Scheme == "wss"
		if websocket {
			source.Scheme = "http" + strings.TrimPrefix(source.Scheme, "ws")
		}
		if mapped := targets[frameOriginKey(source)]; mapped != "" {
			if websocket {
				mapped = "wss" + strings.TrimPrefix(mapped, "https")
			}
			fields[i+1] = mapped + source.EscapedPath()
			changed = true
		}
	}
	if !changed {
		return directive
	}
	return strings.Join(fields, " ")
}
