// Package webpage makes a web page of a program: one .html file that contains
// the interpreter and works without a network, the same as the editor's
// "Export as a web page".
package webpage

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"html"
	"regexp"
	"strings"

	"github.com/jeanlazarou/layer/pkg/interpreter"
)

// template is the page without a program: the player and the interpreter,
// built by `pnpm build:page` (visual-editor/frontend/pagePlugin.ts). Its
// %LAYER_…% marks are what HTML replaces.
//
//go:embed page.html
var template string

// Page is a program to put in a page.
type Page struct {
	// Name is the page's title, and what an app keeps its model under.
	Name string
	// Source is the .layer file.
	Source string
	// Vars are the values of variables, as with the CLI's -D.
	Vars map[string]interface{}
}

var (
	comments = regexp.MustCompile(`(?m)#.*$`)
	scene    = regexp.MustCompile(`\bscene\s*\(`)
)

// IsPicture tells whether the page will give the program the time, as t: the
// player's rule (usesScene in visual-editor/frontend/src/program.ts).
func (p Page) IsPicture() bool {
	return scene.MatchString(comments.ReplaceAllString(p.Source, ""))
}

// HTML returns the page. It doesn't check the program.
func (p Page) HTML() (string, error) {
	vars := map[string]json.RawMessage{}
	for name, value := range p.Vars {
		data, err := interpreter.EncodeData(value)
		if err != nil {
			return "", fmt.Errorf("variable %s: %w", name, err)
		}
		vars[name] = json.RawMessage(data)
	}
	// json.Marshal escapes <, so the program can't end its script element.
	program, err := json.Marshal(struct {
		Name   string                     `json:"name"`
		Source string                     `json:"source"`
		Vars   map[string]json.RawMessage `json:"vars"`
	}{p.Name, p.Source, vars})
	if err != nil {
		return "", err
	}

	class := ""
	if p.IsPicture() {
		class = "scene" // black until the program has run
	}
	// In one pass: the program may contain the marks.
	return strings.NewReplacer(
		"%LAYER_CLASS%", class,
		"%LAYER_TITLE%", html.EscapeString(p.Name),
		"%LAYER_PROGRAM%", string(program),
	).Replace(template), nil
}

// IsExported tells whether an HTML file is a page made by an export.
func IsExported(page []byte) bool {
	return bytes.Contains(page[:min(len(page), 1000)], []byte("<!-- Made with Layer."))
}
