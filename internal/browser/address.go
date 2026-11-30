package browser

import (
	"errors"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

var errAddress = errors.New("Enter a hostname or an HTTP or HTTPS address")

func address(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 4096 || strings.ContainsAny(value, " \t\r\n\\") {
		return "", errAddress
	}
	schemeAt := strings.Index(value, "://")
	explicit := schemeAt >= 0 && !strings.Contains(value[:schemeAt], "/")
	if !explicit {
		if ip, err := netip.ParseAddr(value); err == nil && ip.Is6() {
			value = "[" + value + "]"
		}
		value = "https://" + value
	}
	u, err := url.Parse(value)
	if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return "", errAddress
	}
	port := u.Port()
	if port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return "", errAddress
		}
	}
	if !explicit && port != "443" {
		host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
		ip, _ := netip.ParseAddr(host)
		if port != "" || strings.HasSuffix(host, ".localhost") ||
			(!ip.IsValid() && !strings.Contains(host, ".")) ||
			ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
			u.Scheme = "http"
		}
	}
	return u.String(), nil
}

func frameOriginKey(origin *url.URL) string {
	return origin.Scheme + "://" + net.JoinHostPort(strings.ToLower(origin.Hostname()), originPort(origin))
}
