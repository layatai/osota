package browser

import (
	"context"
	"net"
	"net/netip"
	"os/exec"
	"strings"
)

func serverAddresses(ctx context.Context, host string) ([]netip.Addr, error) {
	if address, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{address}, nil
	}
	name := strings.ToLower(strings.TrimSuffix(host, "."))
	if name == "localhost" || strings.HasSuffix(name, ".localhost") {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1"), netip.IPv6Loopback()}, nil
	}
	path, err := exec.LookPath("getent")
	if err != nil {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	// getent preserves Linux NSS and split DNS even in Osota's static builds.
	output, err := exec.CommandContext(ctx, path, "--", "ahosts", host).Output()
	if err != nil {
		return nil, err
	}
	var addresses []netip.Addr
	seen := make(map[netip.Addr]bool)
	for line := range strings.SplitSeq(string(output), "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		address, err := netip.ParseAddr(fields[0])
		if err == nil && !seen[address] {
			seen[address] = true
			addresses = append(addresses, address)
		}
	}
	if len(addresses) == 0 {
		return nil, &net.DNSError{Name: host, Err: "no addresses returned"}
	}
	return addresses, nil
}
