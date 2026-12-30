package main

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/interpreter"
)

// repoRoot is the repository root, relative to this package directory.
var repoRoot, _ = filepath.Abs("../../..")

func runCLI(t *testing.T, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code = run(args, &out, &errOut)
	return code, out.String(), errOut.String()
}

var (
	resultComment = regexp.MustCompile(`(?m)^#\s*Result:\s*(.+)$`)
	// Apps document their behaviour with messages and the model they lead to:
	//   # Send: "inc"
	//   # Model: {count: 1}
	sendComment  = regexp.MustCompile(`(?m)^#\s*Send:\s*(.+)$`)
	modelComment = regexp.MustCompile(`(?m)^#\s*Model:\s*(.+)$`)
	// Variables for @layers conditions, as with -D:  # Define: weight=12
	defineComment = regexp.MustCompile(`(?m)^#\s*Define:\s*(\S+)\s*$`)
)

// TestExamples runs every program in examples/. When an example documents
// its result with a "# Result: ..." comment, the output must match it. An
// app example's "# Send: ..." messages are sent in order, and the final
// model must match its "# Model: ..." comment. "# Define: name=value" lines
// are passed as -D.
func TestExamples(t *testing.T) {
	files, err := filepath.Glob(filepath.Join(repoRoot, "examples", "*.layer"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no examples found: %v", err)
	}
	for _, file := range files {
		t.Run(filepath.Base(file), func(t *testing.T) {
			t.Chdir(t.TempDir()) // the data layer writes files relative to cwd
			interpreter.ResetStorage()
			src, _ := os.ReadFile(file)

			args := []string{"run"}
			for _, m := range defineComment.FindAllSubmatch(src, -1) {
				args = append(args, "-D", string(m[1]))
			}
			for _, m := range sendComment.FindAllSubmatch(src, -1) {
				args = append(args, "--send", string(m[1]))
			}
			code, stdout, stderr := runCLI(t, append(args, file)...)
			if code != 0 {
				t.Fatalf("exit %d\n%s", code, stderr)
			}
			if m := modelComment.FindSubmatch(src); m != nil {
				want := "model: " + strings.TrimSpace(string(m[1]))
				if got := strings.SplitN(stdout, "\n", 2)[0]; got != want {
					t.Errorf("after the documented messages: %q, documented as %q", got, want)
				}
			}
			if m := resultComment.FindSubmatch(src); m != nil {
				want := strings.TrimSpace(string(m[1]))
				if got := strings.TrimSpace(stdout); got != want {
					t.Errorf("result %q, documented as %q", got, want)
				}
			}
		})
	}
}

var layerBlock = regexp.MustCompile("(?s)```layer\n(.*?)```")

// TestReadmePrograms runs every complete program (a ```layer block that
// starts with @layers) in README.md, so the front page never shows code
// that does not work.
func TestReadmePrograms(t *testing.T) {
	readme, err := os.ReadFile(filepath.Join(repoRoot, "README.md"))
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, m := range layerBlock.FindAllSubmatch(readme, -1) {
		block := string(m[1])
		if !strings.HasPrefix(strings.TrimSpace(block), "@layers") {
			continue
		}
		count++
		file := filepath.Join(t.TempDir(), "readme.layer")
		if err := os.WriteFile(file, []byte(block), 0o644); err != nil {
			t.Fatal(err)
		}
		if code, _, stderr := runCLI(t, "run", file); code != 0 {
			t.Errorf("README program %d failed:\n%s\n--- program ---\n%s", count, stderr, block)
		}
	}
	if count == 0 {
		t.Fatal("no complete programs found in README.md")
	}
}

func writeProgram(t *testing.T, src string) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "p.layer")
	if err := os.WriteFile(file, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestCLIVariablesDriveConditionalLayers(t *testing.T) {
	file := writeProgram(t, `@layers [core, loud if env == "dev"]
@layer core { fn greet() = "hello" }
@layer loud { fn greet() = "HELLO" }
greet()`)

	// The condition references env, so it must be defined; -D provides it.
	if code, _, stderr := runCLI(t, "run", file); code != 1 || !strings.Contains(stderr, "condition for layer 'loud'") {
		t.Errorf("without -D: exit %d, stderr %q", code, stderr)
	}
	if _, out, _ := runCLI(t, "run", "-D", "env=prod", file); strings.TrimSpace(out) != "hello" {
		t.Errorf("with -D env=prod: got %q", out)
	}
	if _, out, _ := runCLI(t, "run", "-D", "env=dev", file); strings.TrimSpace(out) != "HELLO" {
		t.Errorf("with -D env=dev: got %q", out)
	}
}

func TestCLIReportsLocatedErrors(t *testing.T) {
	file := writeProgram(t, "@layers [core]\n@layer core {\n  fn f(x) = x + 1\n}\nf(\"a\")")
	code, _, stderr := runCLI(t, file)
	if code != 1 {
		t.Errorf("exit code %d, want 1", code)
	}
	if !strings.Contains(stderr, file+":3:15: runtime error: operator +") || !strings.Contains(stderr, "in core.f") {
		t.Errorf("stderr: %s", stderr)
	}
}

func TestCLICheckDoesNotRunMain(t *testing.T) {
	file := writeProgram(t, "@layers [core, debug]\nlog(\"side effect\")")
	code, stdout, stderr := runCLI(t, "check", file)
	if code != 0 || !strings.HasSuffix(strings.TrimSpace(stdout), ": ok") || strings.Contains(stderr, "side effect") {
		t.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	bad := writeProgram(t, "@layers [core]\n@layer core {\n fn f() = nope\n}\n1")
	if code, _, stderr := runCLI(t, "check", bad); code != 1 || !strings.Contains(stderr, "3:11: check error: undefined name 'nope'") {
		t.Errorf("code=%d stderr=%q", code, stderr)
	}
}

func TestCLIUsage(t *testing.T) {
	if code, _, _ := runCLI(t); code != 2 {
		t.Errorf("no args: exit %d, want 2", code)
	}
	if code, out, _ := runCLI(t, "--help"); code != 0 || !strings.Contains(out, "usage") {
		t.Errorf("--help: exit %d, out %q", code, out)
	}
}

func TestCLISendsMessagesToApps(t *testing.T) {
	file := writeProgram(t, `@layers [core, ui]
@layer core {
  fn update(msg, m) = match msg with | "inc" -> {m | n: m.n + 1} | {set: v} -> {m | n: v}
}
@layer ui {
  fn page(m) = text("n = {m.n}")
}
app({init: {n: 0}, update: update, view: page})`)

	code, stdout, stderr := runCLI(t, "run", "--send", `{set: 40}`, "--send", `"inc"`, "--send", `"inc"`, file)
	if code != 0 || !strings.HasPrefix(stdout, "model: {n: 42}\n<text content=\"n = 42\" />") {
		t.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
	}

	if code, _, stderr := runCLI(t, "run", "--send", `"inc"`, writeProgram(t, "@layers [core]\n1")); code != 1 || !strings.Contains(stderr, "does not return an app") {
		t.Errorf("--send on a non-app: code=%d stderr=%q", code, stderr)
	}
}

func TestParseValue(t *testing.T) {
	for text, want := range map[string]interface{}{
		"12": int64(12), "1.5": 1.5, "true": true, "false": false,
		"T": "T", "f": "f", "True": "True", "dev": "dev", "": "",
	} {
		if got := parseValue(text); got != want {
			t.Errorf("%q: expected %v, got %v", text, want, got)
		}
	}
}

func TestCLIExport(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	write := func(name, content string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	read := func(name string) string {
		t.Helper()
		content, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		return string(content)
	}
	write("a&b.layer", "@layers [core, extra if env == \"dev\"]\n@layer extra { }\n\"</script> %LAYER_TITLE%\"")

	code, stdout, stderr := runCLI(t, "export", "-D", "env=dev", "-D", "size=2.0", "a&b.layer")
	if code != 0 || stdout != "a&b.html\n" {
		t.Fatalf("exit %d, %q\n%s", code, stdout, stderr)
	}
	page := read("a&b.html")
	for _, want := range []string{
		"<title>a&amp;b</title>",
		`<html lang="en" class="">`,
		`"vars":{"env":"dev","size":2.0}`,
		// Text of the program ends no script element and isn't replaced.
		`\"\u003c/script\u003e %LAYER_TITLE%\"`,
	} {
		if !strings.Contains(page, want) {
			t.Errorf("the page doesn't contain %s", want)
		}
	}

	// A picture gets t from the page, and a variable without a value its default.
	write("picture.layer", "@layers [core, ui, late if speed > 2]\n@layer late { }\nscene({shapes: [circle({x: t})]})")
	if code, _, stderr := runCLI(t, "export", "-o", "p.html", "picture.layer"); code != 0 {
		t.Fatalf("exit %d\n%s", code, stderr)
	}
	if !strings.Contains(read("p.html"), `<html lang="en" class="scene">`) {
		t.Error("the page of a picture is not dark")
	}

	// The program isn't run: it would have its effects here.
	write("effect.layer", "@layers [core, data]\nwrite_file(\"made.txt\", \"x\")")
	if code, _, stderr := runCLI(t, "export", "effect.layer"); code != 0 {
		t.Fatalf("exit %d\n%s", code, stderr)
	}
	if _, err := os.Stat("made.txt"); err == nil {
		t.Error("export ran the program")
	}
}

func TestCLIExportRefuses(t *testing.T) {
	t.Chdir(t.TempDir())
	for name, content := range map[string]string{
		"bad.layer":  "@layers [core]\nnope(1)",
		"page.layer": "@layers [core]\n1 + 1",
		"page.html":  "<p>written by hand</p>",
	} {
		if err := os.WriteFile(name, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"export", "bad.layer"}, "bad.layer:2:1: check error: undefined name 'nope'"},
		{[]string{"export", "page.layer"}, "page.html exists and is not an exported page: choose a name with -o"},
		{[]string{"export", "-o", "page.layer", "page.layer"}, "-o page.layer is the program itself"},
		{[]string{"export", "-D", "x=inf", "page.layer"}, "variable x: "},
		{[]string{"export", "--send", "1", "page.layer"}, "flag provided but not defined"},
		{[]string{"run", "-o", "x.html", "page.layer"}, "flag provided but not defined"},
	} {
		if code, _, stderr := runCLI(t, c.args...); code == 0 || !strings.Contains(stderr, c.want) {
			t.Errorf("%v: exit %d, %s", c.args, code, stderr)
		}
	}
	if _, err := os.Stat("bad.html"); err == nil {
		t.Error("a program with errors was exported")
	}
	if page, _ := os.ReadFile("page.html"); string(page) != "<p>written by hand</p>" {
		t.Error("a page written by hand was replaced")
	}
	// Asked for by name, or made by an export before, it is replaced.
	for _, args := range [][]string{{"export", "-o", "page.html", "page.layer"}, {"export", "page.layer"}} {
		if code, _, stderr := runCLI(t, args...); code != 0 {
			t.Errorf("%v: exit %d, %s", args, code, stderr)
		}
	}
}
