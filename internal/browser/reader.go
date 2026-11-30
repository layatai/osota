package browser

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/chromedp/chromedp"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

const maxReaderBytes = 1 << 20

var errReaderTooLarge = errors.New("This page is too large for the read-only view.")

func readerSnapshot(ctx context.Context, destination string) (string, error) {
	if destination != "" {
		url, err := address(destination)
		if err != nil {
			return "", err
		}
		if _, err := chromedp.Run(ctx, chromedp.Navigate(url)); err != nil {
			return "", errors.New("Chromium could not load that page for the read-only view.")
		}
	}
	expression := `(() => {
		const body = document.body?.outerHTML ?? '';
		return body.length <= ` + strconv.Itoa(maxReaderBytes) + ` ? body : null;
	})()`
	body, err := chromedp.Run(ctx, chromedp.Evaluate[*string](expression))
	if err != nil {
		return "", errors.New("Could not capture the page’s HTML.")
	}
	if body == nil {
		return "", errReaderTooLarge
	}
	return readerHTML(*body)
}

func readerHTML(source string) (string, error) {
	if len(source) > maxReaderBytes {
		return "", errReaderTooLarge
	}
	document, err := html.Parse(strings.NewReader(source))
	if err != nil {
		return "", errors.New("Could not read the page’s HTML.")
	}
	body := readerBody(document)
	var result strings.Builder
	if body != nil {
		safe := &html.Node{Type: html.DocumentNode}
		for child := body.FirstChild; child != nil; child = child.NextSibling {
			appendReaderContent(safe, child)
		}
		if err := html.Render(&result, safe); err != nil {
			return "", errors.New("Could not format the read-only view.")
		}
	}
	if result.Len() > maxReaderBytes {
		return "", errReaderTooLarge
	}
	if strings.TrimSpace(result.String()) == "" {
		return "", errors.New("This page has no readable HTML.")
	}
	return result.String(), nil
}

func readerBody(document *html.Node) *html.Node {
	for child := document.FirstChild; child != nil; child = child.NextSibling {
		if child.DataAtom == atom.Html {
			for section := child.FirstChild; section != nil; section = section.NextSibling {
				if section.DataAtom == atom.Body {
					return section
				}
			}
		}
	}
	return nil
}

func appendReaderContent(parent, node *html.Node) {
	switch node.Type {
	case html.TextNode:
		parent.AppendChild(&html.Node{Type: html.TextNode, Data: node.Data})
	case html.ElementNode:
		if node.Namespace != "" {
			return
		}
		for _, attribute := range node.Attr {
			if attribute.Key == "hidden" {
				return
			}
		}
		switch node.DataAtom {
		case atom.Script, atom.Style, atom.Template, atom.Noscript, atom.Iframe, atom.Frame,
			atom.Object, atom.Embed, atom.Canvas, atom.Audio, atom.Video, atom.Button, atom.Select,
			atom.Textarea, atom.Input, atom.Datalist, atom.Dialog:
			return
		case atom.Img:
			for _, attribute := range node.Attr {
				if attribute.Key == "alt" && attribute.Val != "" {
					parent.AppendChild(&html.Node{Type: html.TextNode, Data: "[" + attribute.Val + "]"})
					break
				}
			}
			return
		case atom.Article, atom.Section, atom.Main, atom.Div, atom.Header, atom.Footer, atom.P,
			atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.Blockquote, atom.Pre, atom.Code,
			atom.Ul, atom.Ol, atom.Li, atom.Dl, atom.Dt, atom.Dd, atom.Strong, atom.Em, atom.B, atom.I,
			atom.U, atom.Small, atom.S, atom.Sub, atom.Sup, atom.Figure, atom.Figcaption, atom.Br, atom.Hr,
			atom.Table, atom.Caption, atom.Thead, atom.Tbody, atom.Tfoot, atom.Tr, atom.Th, atom.Td:
			safe := &html.Node{Type: html.ElementNode, DataAtom: node.DataAtom, Data: node.Data}
			parent.AppendChild(safe)
			parent = safe
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			appendReaderContent(parent, child)
		}
	}
}
