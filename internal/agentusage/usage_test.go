package agentusage

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReadOnlyUsageFieldsAndSkipUnusableRecords(t *testing.T) {
	dir := t.TempDir()
	write := func(name, value string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("codex.json", `{
		"schemaVersion":1,"id":"codex","name":"Codex","ready":true,"tierLabel":"Pro",
		"hasLocalStats":true,"todayTotalTokens":2100,"todaySessions":2,"limitsStale":true,
		"updatedAt":"2026-12-02T00:05:45.123456+00:00",
		"limits":[{"label":"Weekly","percent":0.37,"resetsAt":"2026-12-04T18:00:00+00:00"},
			{"label":"Invalid","percent":137},{"label":"No value"}],
		"accounts":[{"label":"Private","email":"not-for-the-web@example.org","apiKey":"secret"}],
		"authHelpText":"secret", "recentDays":[{"prompt":"private transcript"}]
	}`)
	write("zai.json", `{"schemaVersion":1,"id":"zai","name":"Z.ai","balance":{"remaining":1.41,"currency":"USD"}}`)
	write("unused.json", `{"schemaVersion":1,"id":"unused","name":"Unused"}`)
	write("wrong.json", `{"schemaVersion":1,"id":"codex","name":"Codex","ready":true}`)
	write("broken.json", `{"schemaVersion":1`)
	write("big.json", strings.Repeat(" ", maxRecord+1))
	external := filepath.Join(t.TempDir(), "private.json")
	if err := os.WriteFile(external, []byte(`{"schemaVersion":1,"id":"private","name":"Private","ready":true}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(external, filepath.Join(dir, "private.json")); err != nil {
		t.Fatal(err)
	}
	values, err := Read(dir)
	if err != nil || len(values) != 2 {
		t.Fatalf("Read() = %v, %v", values, err)
	}
	codex := values[0]
	if codex.ID != "codex" || codex.TodayTotalTokens != 2100 || !codex.LimitsStale || len(codex.Limits) != 1 ||
		*codex.Limits[0].Percent != .37 || codex.Limits[0].ResetsAt != "2026-12-04T18:00:00Z" {
		t.Fatalf("invalid limits or stats: %+v", codex)
	}
	if values[1].Balance == nil || *values[1].Balance.Remaining != 1.41 {
		t.Fatalf("invalid balance: %+v", values[1])
	}
	wire, err := json.Marshal(values)
	if err != nil || strings.Contains(string(wire), "secret") || strings.Contains(string(wire), "transcript") || strings.Contains(string(wire), "@example.org") {
		t.Fatalf("private fields reached the API: %s (%v)", wire, err)
	}
}

func TestReadHandlesMissingCache(t *testing.T) {
	if values, err := Read(filepath.Join(t.TempDir(), "missing")); err != nil || values == nil || len(values) != 0 {
		t.Fatalf("Read missing directory = %v, %v", values, err)
	}
}
