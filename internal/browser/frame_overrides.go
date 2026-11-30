package browser

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// SetHTMLFrameOverrides configures exact upstream origins for HTML iframe mode.
func (m *Relays) SetHTMLFrameOverrides(value string) error {
	allowed := make(map[string]bool)
	for entry := range strings.SplitSeq(value, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		origin, err := url.Parse(entry)
		if err != nil || (origin.Scheme != "https" && origin.Scheme != "http") ||
			origin.Hostname() == "" || strings.Contains(origin.Hostname(), "*") || origin.User != nil ||
			(origin.Path != "" && origin.Path != "/") || origin.ForceQuery || origin.RawQuery != "" || origin.Fragment != "" {
			return fmt.Errorf("invalid HTML frame override origin %q", entry)
		}
		port, err := strconv.ParseUint(originPort(origin), 10, 16)
		if err != nil || port == 0 {
			return fmt.Errorf("invalid HTML frame override port in %q", entry)
		}
		allowed[frameOriginKey(origin)] = true
	}
	m.mu.Lock()
	m.frameOverrides = allowed
	m.mu.Unlock()
	return nil
}

func frameOriginKey(origin *url.URL) string {
	return origin.Scheme + "://" + net.JoinHostPort(strings.ToLower(origin.Hostname()), originPort(origin))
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
