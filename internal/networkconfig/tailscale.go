package networkconfig

import (
	"context"
	"net/netip"
	"slices"
	"strings"
	"time"
	"unicode"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
)

// Tailnet exposes the fields needed by Osota's read-only Tailscale panel.
type Tailnet struct {
	State    string           `json:"state"`
	Self     *TailnetDevice   `json:"self,omitempty"`
	Devices  []TailnetDevice  `json:"devices"`
	ExitNode *TailnetExitNode `json:"exitNode,omitempty"`
}

type TailnetDevice struct {
	Name      string       `json:"name"`
	Hostname  string       `json:"hostname,omitempty"`
	DNSName   string       `json:"dnsName,omitempty"`
	Addresses []netip.Addr `json:"addresses,omitempty"`
	Online    bool         `json:"online"`
}

type TailnetExitNode struct {
	Name   string `json:"name"`
	Online bool   `json:"online"`
}

func ReadTailnet(ctx context.Context) (Tailnet, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	client := &local.Client{}
	status, err := client.Status(ctx)
	if err != nil {
		return Tailnet{}, err
	}
	return describeTailnet(status), nil
}

func describeTailnet(status *ipnstate.Status) Tailnet {
	net := Tailnet{State: "unavailable", Devices: []TailnetDevice{}}
	switch status.BackendState {
	case "Running":
		net.State = "running"
	case "Starting":
		net.State = "starting"
	case "Stopped":
		net.State = "stopped"
	case "NeedsLogin":
		net.State = "needs-login"
	case "NeedsMachineAuth":
		net.State = "needs-approval"
	}
	if status.Self != nil {
		self := describeDevice(status.Self)
		net.Self = &self
	}
	if status.ExitNodeStatus != nil {
		name := "Unknown device"
		for _, addr := range status.ExitNodeStatus.TailscaleIPs {
			if addr.IsValid() {
				name = addr.Addr().String()
				break
			}
		}
		net.ExitNode = &TailnetExitNode{Name: name, Online: status.ExitNodeStatus.Online}
	}
	for _, peer := range status.Peer {
		// Match tailscale status: omit remote devices visible only because this node was shared with them.
		if peer == nil || peer.ShareeNode {
			continue
		}
		device := describeDevice(peer)
		net.Devices = append(net.Devices, device)
		if net.ExitNode != nil && peer.ID == status.ExitNodeStatus.ID {
			net.ExitNode.Name = device.Name
		}
	}
	slices.SortFunc(net.Devices, func(a, b TailnetDevice) int {
		if a.Online != b.Online {
			if a.Online {
				return -1
			}
			return 1
		}
		if order := strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)); order != 0 {
			return order
		}
		return strings.Compare(a.DNSName, b.DNSName)
	})
	return net
}

func describeDevice(peer *ipnstate.PeerStatus) TailnetDevice {
	d := TailnetDevice{Hostname: deviceName(peer.HostName), DNSName: deviceName(strings.TrimSuffix(peer.DNSName, ".")), Online: peer.Online}
	for _, address := range peer.TailscaleIPs {
		if address.IsValid() {
			d.Addresses = append(d.Addresses, address)
		}
	}
	d.Name = d.label()
	return d
}

func deviceName(name string) string {
	if len(name) > 253 || strings.ContainsFunc(name, unicode.IsControl) {
		return ""
	}
	return strings.TrimSpace(name)
}

func (d TailnetDevice) label() string {
	if name, _, _ := strings.Cut(d.DNSName, "."); name != "" {
		return name
	}
	if d.Hostname != "" {
		return d.Hostname
	}
	if len(d.Addresses) > 0 {
		return d.Addresses[0].String()
	}
	return "Unnamed device"
}
