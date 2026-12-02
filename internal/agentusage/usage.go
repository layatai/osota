// Package agentusage reads the display-only cache of Omarchy's MIT-licensed Agents panel.
// See github.com/omacom/omarchy/tree/quattro/shell/plugins/agents for the source schema.
package agentusage

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
)

const maxRecord = 512 << 10

var recordName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}\.json$`)
var currencyCode = regexp.MustCompile(`^[A-Z]{3}$`)

type Limit struct {
	Label    string   `json:"label"`
	Title    string   `json:"title,omitempty"`
	Percent  *float64 `json:"percent"` // Omarchy stores the fraction used, not 0–100.
	ResetsAt string   `json:"resetsAt,omitempty"`
}

type Balance struct {
	Remaining *float64 `json:"remaining"`
	Currency  string   `json:"currency"`
}

type Agent struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	TierLabel        string   `json:"tierLabel,omitempty"`
	UpdatedAt        string   `json:"updatedAt,omitempty"`
	Limits           []Limit  `json:"limits,omitempty"`
	LimitsStale      bool     `json:"limitsStale,omitempty"`
	Balance          *Balance `json:"balance,omitempty"`
	TodaySessions    int64    `json:"todaySessions,omitempty"`
	TodayTotalTokens int64    `json:"todayTotalTokens,omitempty"`
}

// Read returns only usage fields, never account objects, login details or raw diagnostics.
func Read(dir string) ([]Agent, error) {
	out := []Agent{}
	root, err := os.OpenRoot(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()
	listing, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	entries, err := listing.ReadDir(128)
	_ = listing.Close()
	if err != nil && err != io.EOF {
		return nil, err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !recordName.MatchString(name) || !entry.Type().IsRegular() {
			continue
		}
		file, err := root.Open(name)
		if err != nil {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(file, maxRecord+1))
		_ = file.Close()
		if err == nil && len(data) <= maxRecord {
			if agent, ok := parseRecord(data, strings.TrimSuffix(name, ".json")); ok {
				out = append(out, agent)
			}
		}
	}
	slices.SortFunc(out, func(a, b Agent) int { return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) })
	return out, nil
}

func parseRecord(data []byte, id string) (Agent, bool) {
	var value struct {
		Agent
		SchemaVersion int  `json:"schemaVersion"`
		Ready         bool `json:"ready"`
		HasLocalStats bool `json:"hasLocalStats"`
	}
	if json.Unmarshal(data, &value) != nil || value.SchemaVersion != 1 || value.ID != id || !validLabel(value.Name) {
		return Agent{}, false
	}
	a := value.Agent
	if !validLabel(a.TierLabel) {
		a.TierLabel = ""
	}
	a.UpdatedAt = wellFormedDate(a.UpdatedAt)
	a.Limits = slices.DeleteFunc(a.Limits, func(l Limit) bool {
		return !validLabel(l.Label) || l.Percent == nil || *l.Percent < 0 || *l.Percent > 1
	})
	a.Limits = a.Limits[:min(12, len(a.Limits))]
	for i := range a.Limits {
		if !validLabel(a.Limits[i].Title) {
			a.Limits[i].Title = ""
		}
		a.Limits[i].ResetsAt = wellFormedDate(a.Limits[i].ResetsAt)
	}
	if a.Balance != nil && (a.Balance.Remaining == nil || !currencyCode.MatchString(a.Balance.Currency)) {
		a.Balance = nil
	}
	if !value.HasLocalStats {
		a.TodaySessions, a.TodayTotalTokens = 0, 0
	} else {
		a.TodaySessions, a.TodayTotalTokens = max(a.TodaySessions, 0), max(a.TodayTotalTokens, 0)
	}
	return a, value.Ready || value.HasLocalStats || len(a.Limits) != 0 || a.Balance != nil
}

func wellFormedDate(date string) string {
	if t, err := time.Parse(time.RFC3339Nano, date); err == nil {
		return t.Format(time.RFC3339)
	}
	return ""
}

func validLabel(value string) bool {
	return len(value) <= 160 && strings.TrimSpace(value) != "" && !strings.ContainsFunc(value, unicode.IsControl)
}
