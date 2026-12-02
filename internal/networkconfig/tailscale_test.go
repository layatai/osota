package networkconfig

import (
	"encoding/json"
	"net/netip"
	"strings"
	"testing"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
)

func TestDescribeTailnetOnlyShowsDeviceDetails(t *testing.T) {
	status := &ipnstate.Status{
		BackendState: "Running",
		AuthURL:      "https://example.invalid/private-sign-in",
		Self: &ipnstate.PeerStatus{
			HostName: "MacPro", DNSName: "macpro.example.ts.net.",
			TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.1"), netip.MustParseAddr("fd7a:115c:a1e0::1")},
		},
		User: map[tailcfg.UserID]tailcfg.UserProfile{1: {LoginName: "private-owner@example.invalid"}},
		Peer: map[key.NodePublic]*ipnstate.PeerStatus{
			key.NewNode().Public(): {ID: "exit", HostName: "Office laptop", DNSName: "office.example.ts.net.", Online: true, CurAddr: "192.168.1.222:41641"},
			key.NewNode().Public(): {HostName: "archive", Online: false},
			key.NewNode().Public(): {HostName: "shared-with", ShareeNode: true},
		},
		ExitNodeStatus: &ipnstate.ExitNodeStatus{ID: "exit", Online: true},
	}
	result := describeTailnet(status)
	if result.State != "running" || result.Self == nil || result.Self.Name != "macpro" || len(result.Self.Addresses) != 2 ||
		len(result.Devices) != 2 || result.Devices[0].Name != "office" || result.Devices[1].Name != "archive" ||
		result.ExitNode == nil || result.ExitNode.Name != "office" || result.Self.DNSName != "macpro.example.ts.net" {
		t.Fatalf("unexpected status: %+v", result)
	}
	wire, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	for _, hidden := range []string{"private-sign-in", "private-owner", "192.168.1.222", "shared-with"} {
		if strings.Contains(string(wire), hidden) {
			t.Errorf("unexpected private field: %s", wire)
		}
	}
}
