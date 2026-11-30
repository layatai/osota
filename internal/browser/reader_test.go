package browser

import (
	"errors"
	"strings"
	"testing"
)

func TestReaderHTMLKeepsReadableMarkupOnly(t *testing.T) {
	source := `<html><head><base href="https://asset.invalid"><meta http-equiv="refresh" content="0;url=https://asset.invalid"></head>
	<body><script>serverState</script><style>@import "https://asset.invalid";</style>
	<main class="page"><h1 onclick="activate()">Title &amp; detail</h1>
	<p><a href="javascript:activate()">Read this</a> <img src="https://asset.invalid" alt="&lt;chart&gt;"></p>
	<ul><li>Item</li></ul><table><tr><td>Cell</td></tr></table><pre><code>&lt;script&gt;</code></pre>
	<form action="https://asset.invalid"><p>Form instructions</p><input value="secret"><textarea>private draft</textarea><button>Submit data</button></form>
	<svg><foreignObject><div>foreign content</div></foreignObject></svg><iframe srcdoc="<p>embedded content</p>"></iframe>
	<div hidden>hidden content</div><template><p>template content</p></template></main></body></html>`
	got, err := readerHTML(source)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"<h1>Title &amp; detail</h1>", "<p>Read this [&lt;chart&gt;]</p>", "<ul><li>Item</li></ul>",
		"<td>Cell</td>", "<pre><code>&lt;script&gt;</code></pre>", "<p>Form instructions</p>",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("snapshot missing %q: %s", want, got)
		}
	}
	for _, blocked := range []string{
		"<script", "<style", "<form", "<iframe", "asset.invalid", "onclick", "class=", "serverState",
		"secret", "private draft", "Submit data", "foreign content", "embedded content", "hidden content", "template content",
	} {
		if strings.Contains(got, blocked) {
			t.Errorf("snapshot retained %q: %s", blocked, got)
		}
	}
}

func TestReaderHTMLRejectsEmptyAndOversizedPages(t *testing.T) {
	if _, err := readerHTML("<body><script>window.x = 1</script></body>"); err == nil {
		t.Fatal("empty snapshot accepted")
	}
	if _, err := readerHTML(strings.Repeat("x", maxReaderBytes+1)); !errors.Is(err, errReaderTooLarge) {
		t.Fatalf("oversized input error = %v", err)
	}
	if _, err := readerHTML(strings.Repeat(">", maxReaderBytes/2)); !errors.Is(err, errReaderTooLarge) {
		t.Fatalf("oversized escaped snapshot error = %v", err)
	}
}
