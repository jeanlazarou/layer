package runner

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/interpreter"
)

func TestRunReportsKinds(t *testing.T) {
	cases := []struct{ src, kind string }{
		{"1 + 1", "value"},
		{"@layers [core, ui]\nview({title: \"t\"})", "ui"},
		{"@layers [core, ui]\nrender(view({title: \"t\"}))", "ui"},
		{"@layers [core]\n@layer core {\n fn f() = 1\n}", "none"},
	}
	for _, c := range cases {
		res := Run(c.src, Options{})
		if !res.Success || res.Kind != c.kind {
			t.Errorf("%q: success=%v kind=%q errors=%v, want kind %q", c.src, res.Success, res.Kind, res.Errors, c.kind)
		}
	}
}

func TestIssuesAreLocated(t *testing.T) {
	cases := []struct {
		src       string
		kind      string
		line, col int
	}{
		{"\"unterminated", "lexer", 1, 14},
		{"@layers [core]\n(1 + ", "parser", 2, 6},
		{"@layers [core]\nnope", "check", 2, 1},
		{"@layers [core]\n1 + \"a\"", "runtime", 2, 3},
	}
	for _, c := range cases {
		res := Run(c.src, Options{})
		if res.Success || len(res.Errors) != 1 {
			t.Fatalf("%q: expected one error, got %+v", c.src, res)
		}
		is := res.Errors[0]
		if is.Kind != c.kind || is.Line != c.line || is.Column != c.col {
			t.Errorf("%q: got %s at %d:%d, want %s at %d:%d (%s)", c.src, is.Kind, is.Line, is.Column, c.kind, c.line, c.col, is.Message)
		}
	}
}

func TestRunFailsCleanlyInsideBuiltins(t *testing.T) {
	// Calling a non-function from inside a builtin is a clean error, not a crash.
	res := Run("@layers [core]\nreduce(λ(a, b) -> a(b), 1, [2])", Options{})
	if res.Success {
		t.Fatalf("expected failure, got %+v", res)
	}
}

func TestDescribe(t *testing.T) {
	res := Describe("@layers [core, debug]\n@layer core {\n fn f(x) = x\n}\n@layer debug {\n fn f(x) = core.f(x)\n}\nf(1)", Options{})
	if !res.Success || res.Description == nil {
		t.Fatalf("%+v", res)
	}
	r := res.Description.Resolutions
	if len(r) != 1 || r[0].Name != "f" || len(r[0].Layers) != 2 || r[0].Layers[0] != "debug" {
		t.Errorf("resolutions: %+v", r)
	}

	// Check errors still produce a description (the editor keeps showing
	// the stack while you fix a typo).
	res = Describe("@layers [core]\n@layer core {\n fn f(x) = typo(x)\n}\n1", Options{})
	if !res.Success || res.Description == nil || len(res.Errors) != 1 {
		t.Errorf("with a check error: %+v", res)
	}
}

// describeRefs renders references as "name>targets" ("core.f>core",
// "~double>core" for a value use, "typo>" when nothing answers).
func describeRefs(refs []interpreter.Reference) string {
	var parts []string
	for _, r := range refs {
		s := r.Name
		if r.Qualifier != "" {
			s = r.Qualifier + "." + s
		}
		if !r.Call {
			s = "~" + s
		}
		parts = append(parts, s+">"+strings.Join(r.Targets, "+"))
	}
	return strings.Join(parts, " ")
}

func TestDescribeCallGraph(t *testing.T) {
	graph := func(source string) map[string]string {
		t.Helper()
		res := Describe(source, Options{})
		if !res.Success || res.Description == nil {
			t.Fatalf("%+v", res)
		}
		out := map[string]string{"main": describeRefs(res.Description.Main)}
		for _, d := range res.Description.Definitions {
			out[d.Layer+"."+d.Name] = describeRefs(d.Refs)
		}
		return out
	}
	expect := func(got map[string]string, want map[string]string) {
		t.Helper()
		for k, v := range want {
			if got[k] != v {
				t.Errorf("%s: got %q, want %q", k, got[k], v)
			}
		}
	}

	// Override: unqualified calls reach the top definition, recursion
	// included (open recursion); core.f is explicit; locals are not
	// references; a function passed as a value is not a call.
	expect(graph(`@layers [core, debug]
@layer core {
  fn double(x) = x * 2
  fn power(b, e) = if e == 0 then 1 else b * power(b, e - 1)
  fn all(xs) = map(xs, double)
}
@layer debug {
  fn power(b, e) = trace("power", core.power)(b, e)
}
let n = 3 in [power(2, n), all([n]), typo(n)]`), map[string]string{
		"core.power":  "power>debug",
		"core.all":    "map>core ~double>core",
		"debug.power": "trace>debug ~core.power>core",
		"main":        "power>debug all>core typo>",
	})

	// Combining modes reach every definer, top first, but recursion from a
	// participating layer stays in that layer.
	expect(graph(`@layers [core, tax] blend: {total: chain}
@layer core {
  fn total(items) =
    match items with
    | [] -> 0
    | [h, ...rest] -> h + total(rest)
}
@layer tax {
  fn total(amount) = amount * 1.25
}
total([1, 2])`), map[string]string{
		"core.total": "total>core",
		"tax.total":  "",
		"main":       "total>tax+core",
	})

	// References are in source order, record fields included (they are
	// stored in a map): the editor lays out its graph from this order.
	for range 10 {
		expect(graph(`@layers [core]
@layer core {
  fn a() = 1
  fn b() = 2
  fn c() = 3
  fn d() = 4
}
{z: d(), y: c(), x: {m | k: b()}, w: a()}`), map[string]string{
			"main": "d>core c>core ~m> b>core a>core",
		})
	}
}

const counterApp = `@layers [core, ui]
@layer core {
  fn update(msg, m) =
    match msg with
    | "inc"     -> {m | n: m.n + 1}
    | {set: v}  -> {m | n: v}
    | "bad"     -> {m | n: λ(x) -> x}
    | "boom"    -> {m | n: m.n + "x"}
}
@layer ui {
  fn page(m) = text("n = {m.n}")
}
app({init: {n: 0}, update: update, view: page})`

func TestAppStartsFromInit(t *testing.T) {
	res := Run(counterApp, Options{})
	if !res.Success || res.Kind != "app" || string(res.Model) != `{"n":0}` || res.ModelText != "{n: 0}" ||
		res.Display != `<text content="n = 0" />` {
		t.Errorf("%+v", res)
	}
}

func TestAppResumesFromModelAndAppliesMessages(t *testing.T) {
	res := Run(counterApp, Options{Model: `{"n":10}`, Messages: []string{`"inc"`, `"inc"`}})
	if !res.Success || string(res.Model) != `{"n":12}` || res.Display != `<text content="n = 12" />` {
		t.Errorf("%+v", res)
	}
	// Floats survive the round trip as floats.
	res = Run(counterApp, Options{Messages: []string{`{"set":2.0}`}})
	if string(res.Model) != `{"n":2.0}` {
		t.Errorf("model %s", res.Model)
	}
}

func TestAppErrors(t *testing.T) {
	cases := []struct {
		opts Options
		want string
	}{
		{Options{Messages: []string{`"bad"`}}, `update returned a model that is not plain data after message "bad": model.n is a function`},
		{Options{Messages: []string{`"boom"`}}, "operator + needs two numbers or two strings"},
		{Options{Model: `{"n":`}, "invalid model"},
		{Options{Send: []string{`λ(x) -> x`}}, "must be plain data"},
	}
	for _, c := range cases {
		res := Run(counterApp, c.opts)
		if res.Success || len(res.Errors) == 0 || !strings.Contains(res.Errors[0].Message, c.want) {
			t.Errorf("%+v: got %+v, want %q", c.opts, res.Errors, c.want)
		}
	}
	// A runtime error inside update is located in the program.
	res := Run(counterApp, Options{Messages: []string{`"boom"`}})
	if res.Errors[0].Line != 8 || res.Errors[0].Trace != "core.update" {
		t.Errorf("location: %+v", res.Errors[0])
	}
}

func TestAppViewMustReturnUI(t *testing.T) {
	src := "@layers [core, ui]\n@layer core {\n fn update(msg, m) = m\n fn page(m) = 42\n}\napp({init: {}, update: update, view: page})"
	res := Run(src, Options{})
	if res.Success || !strings.Contains(res.Errors[0].Message, "an app's view must return a UI component") {
		t.Errorf("%+v", res.Errors)
	}
}

func TestAppViewListBecomesColumn(t *testing.T) {
	src := `@layers [core, ui, extra] blend: {page: collect}
@layer core {
  fn update(msg, m) = m
}
@layer ui {
  fn page(m) = text("main")
}
@layer extra {
  fn page(m) = text("extra")
}
app({init: {}, update: update, view: page})`
	res := Run(src, Options{})
	want := "<container layout=\"vertical\">\n  <text content=\"extra\" />\n  <text content=\"main\" />\n</container>"
	if !res.Success || res.Display != want {
		t.Errorf("display %q errors %+v", res.Display, res.Errors)
	}
}

// Every reported use must point at the name in the source (or at core in
// core.f): the editor rewrites these spans when re-patching a reference.
// Checked over all the examples, string interpolations and non-ASCII
// lines included.
func TestDescribeUsePositions(t *testing.T) {
	files, err := filepath.Glob("../../../examples/*.layer")
	if err != nil || len(files) == 0 {
		t.Fatalf("no examples found: %v", err)
	}
	extra := `@layers [core, debug]
@layer core {
  fn f(x) = x + 1
  fn g(x) = "f gives {f(x)} and {core.f(x)}"
}
@layer debug {
  fn f(x) = core.f(core.f(x))
}
[f(1), g(2), map([1], f)]`
	sources := map[string]string{"inline": extra}
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		sources[filepath.Base(file)] = string(data)
	}
	for name, source := range sources {
		res := Describe(source, Options{DefaultVars: true}) // as the editor does
		if !res.Success || res.Description == nil {
			t.Fatalf("%s: %+v", name, res.Errors)
		}
		lines := strings.Split(source, "\n")
		check := func(where string, refs []interpreter.Reference) {
			for _, r := range refs {
				want := r.Name
				if r.Qualifier != "" {
					want = r.Qualifier + "." + r.Name
				}
				if len(r.Uses) != r.Count {
					t.Errorf("%s %s: %d uses for count %d", name, where, len(r.Uses), r.Count)
				}
				for _, u := range r.Uses {
					line := []rune(lines[u.Line-1]) // columns count runes
					if u.Column < 1 || u.Column > len(line) || !strings.HasPrefix(string(line[u.Column-1:]), want) {
						t.Errorf("%s %s: use of %s at %d:%d points at %q", name, where, want, u.Line, u.Column, line)
					}
				}
			}
		}
		check("main", res.Description.Main)
		for _, d := range res.Description.Definitions {
			check(d.Layer+"."+d.Name, d.Refs)
		}
	}
}

// A preview run sees its own data.set but leaves the store as it was, and
// the built-ins that change files fail instead of writing.
func TestPreviewLeavesNoTrace(t *testing.T) {
	interpreter.ResetStorage()
	defer interpreter.ResetStorage()
	get := `@layers [core, data]
data.unwrap(data.get("k"), "unset")`
	set := func(v string) string {
		return `@layers [core, data]
let _ = data.set("k", "` + v + `") in data.unwrap(data.get("k"), "unset")`
	}

	if res := Run(set("real"), Options{}); res.Display != "real" {
		t.Fatalf("set: %+v", res)
	}
	if res := Run(set("preview"), Options{Preview: true}); res.Display != "preview" {
		t.Fatalf("preview should see its own write: %+v", res)
	}
	if res := Run(get, Options{}); res.Display != "real" {
		t.Fatalf("after a preview, got %s, want the value from before it", res.Display)
	}

	dir := t.TempDir()
	file := filepath.Join(dir, "out.json")
	res := Run(`@layers [core, data]
data.write_json("`+file+`", {a: 1})`, Options{Preview: true})
	if res.Success || len(res.Errors) == 0 || !strings.Contains(res.Errors[0].Message, "write_json is not run in a preview") {
		t.Fatalf("write_json in a preview: %+v", res)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("a preview wrote %s", file)
	}
	// The same program writes normally outside previews.
	if res := Run(`@layers [core, data]
data.write_json("`+file+`", {a: 1})`, Options{}); !res.Success {
		t.Fatalf("write_json: %+v", res)
	}
}

const conditional = `@layers [core, bulk if weight >= 10, remote if distance > 200, express if distance < 50 and weight < 5] blend: chain
@layer core { fn price(w) = 5 + w }
@layer bulk { fn price(p) = p * 2 }
@layer remote { fn price(p) = p + 100 }
@layer express { fn price(p) = p + 1000 }
price(weight)`

func TestDefaultVars(t *testing.T) {
	// Without values, the conditions fail, as on the command line.
	if res := Run(conditional, Options{}); res.Success || !strings.Contains(res.Errors[0].Message, "undefined variable: weight") {
		t.Errorf("without vars: %+v", res)
	}
	// Defaults: weight 10 (bulk on), distance 200 (remote and express off).
	if res := Run(conditional, Options{DefaultVars: true}); !res.Success || res.Display != "30" {
		t.Errorf("with defaults: %+v", res)
	}
	res := Run(conditional, Options{DefaultVars: true, Vars: map[string]interface{}{"weight": int64(2), "distance": 30.5}})
	if !res.Success || res.Display != "1007" {
		t.Errorf("with vars: %+v", res)
	}
}

func TestDescribeReportsConditions(t *testing.T) {
	res := Describe(conditional, Options{DefaultVars: true, Vars: map[string]interface{}{"distance": 0.5}})
	if !res.Success {
		t.Fatalf("%+v", res)
	}
	vars := fmt.Sprintf("%+v", res.Variables)
	want := "[{ConditionVar:{Name:weight Values:[10 5] Layers:[bulk express] numeric:false} Value:10 Default:true Integer:true} {ConditionVar:{Name:distance Values:[200 50] Layers:[remote express] numeric:false} Value:0.5 Default:false Integer:true}]"
	if vars != want {
		t.Errorf("variables\n %s\nwant\n %s", vars, want)
	}
	if got := fmt.Sprintf("%v", res.Conditions); got != "[{bulk true } {remote false } {express false }]" {
		t.Errorf("conditions %s", got)
	}
	// A condition that fails is reported per layer, and loading fails.
	res = Describe(conditional, Options{DefaultVars: true, Vars: map[string]interface{}{"weight": "heavy"}})
	if res.Success || len(res.Conditions) != 3 || res.Conditions[0].Active || res.Conditions[0].Error == "" {
		t.Errorf("failing condition: %+v", res)
	}
}

func TestConditionGrid(t *testing.T) {
	x := GridAxis{Name: "weight", Values: []interface{}{int64(0), int64(4), int64(10)}}
	y := GridAxis{Name: "distance", Values: []interface{}{int64(20), int64(100), int64(300)}}
	res := ConditionGrid(conditional, Options{DefaultVars: true}, x, y)
	if !res.Success {
		t.Fatalf("%+v", res)
	}
	if got := strings.Join(res.Layers, ","); got != "bulk,remote,express" {
		t.Errorf("layers %s", got)
	}
	// bulk = 1, remote = 2, express = 4
	if got := fmt.Sprint(res.Cells); got != "[[4 4 1] [0 0 1] [2 2 3]]" {
		t.Errorf("cells %s", got)
	}
	res = ConditionGrid(conditional, Options{DefaultVars: true}, GridAxis{Name: "weight", Values: []interface{}{"a"}}, y)
	if !res.Success || fmt.Sprint(res.Cells) != "[[-1] [-1] [-1]]" {
		t.Errorf("failing cells: %+v", res)
	}
}

func TestCalculatedConditionVariableDefaultsToZero(t *testing.T) {
	src := "@layers [core, late if t % 8 > 6.5]\n@layer core { fn f() = \"core\" }\n@layer late { fn f() = \"late {t}\" }\nf()"
	if res := Run(src, Options{DefaultVars: true}); !res.Success || res.Display != "core" {
		t.Errorf("default: %+v", res)
	}
	if res := Run(src, Options{Vars: map[string]interface{}{"t": 7.5}}); !res.Success || res.Display != "late 7.5" {
		t.Errorf("t = 7.5: %+v", res)
	}
}

func TestSceneResult(t *testing.T) {
	res := Run("@layers [core, ui]\nscene({shapes: [circle({x: 1})]})", Options{})
	if !res.Success || res.Kind != "scene" || res.Display != "<scene: 1 shape>" || !strings.Contains(string(res.Scene), `"shape":"circle"`) {
		t.Errorf("got %+v", res)
	}
}
