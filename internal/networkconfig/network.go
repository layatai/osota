package networkconfig

import (
	"context"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type Interface struct {
	Name      string   `json:"name"`
	Addresses []string `json:"addresses"`
}

type DNS struct {
	Source        string   `json:"source"`
	Nameservers   []string `json:"nameservers"`
	SearchDomains []string `json:"searchDomains"`
	LinkServers   string   `json:"linkServers,omitempty"`
	LinkDomains   string   `json:"linkDomains,omitempty"`
	Error         string   `json:"error,omitempty"`
}

type Config struct {
	Hostname   string      `json:"hostname"`
	Interfaces []Interface `json:"interfaces"`
	DNS        DNS         `json:"dns"`
}

func Read(ctx context.Context) (Config, error) {
	hostname, err := os.Hostname()
	if err != nil {
		return Config{}, err
	}
	links, err := net.Interfaces()
	if err != nil {
		return Config{}, err
	}
	config := Config{Hostname: hostname, Interfaces: []Interface{}}
	for _, link := range links {
		addresses, err := link.Addrs()
		if err != nil || len(addresses) == 0 {
			continue
		}
		entry := Interface{Name: link.Name, Addresses: make([]string, 0, len(addresses))}
		for _, address := range addresses {
			entry.Addresses = append(entry.Addresses, address.String())
		}
		config.Interfaces = append(config.Interfaces, entry)
	}
	const resolver = "/etc/resolv.conf"
	content, err := os.ReadFile(resolver)
	config.DNS = parseDNS(string(content))
	config.DNS.Source = resolver
	if source, err := filepath.EvalSymlinks(resolver); err == nil {
		config.DNS.Source = source
	}
	if err != nil {
		config.DNS.Error = "Could not read the system resolver configuration."
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if path, err := exec.LookPath("resolvectl"); err == nil {
		config.DNS.LinkServers = resolved(ctx, path, "dns")
		config.DNS.LinkDomains = resolved(ctx, path, "domain")
	}
	return config, nil
}

func resolved(ctx context.Context, path, setting string) string {
	result, err := exec.CommandContext(ctx, path, "--no-pager", setting).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(result))
}

func parseDNS(content string) DNS {
	result := DNS{Nameservers: []string{}, SearchDomains: []string{}}
	for line := range strings.SplitSeq(content, "\n") {
		if i := strings.IndexAny(line, "#;"); i >= 0 {
			line = line[:i]
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		switch fields[0] {
		case "nameserver":
			if _, err := netip.ParseAddr(fields[1]); err == nil {
				result.Nameservers = append(result.Nameservers, fields[1])
			}
		case "search":
			result.SearchDomains = fields[1:]
		case "domain":
			result.SearchDomains = fields[1:2]
		}
	}
	return result
}
