package interpreter

import (
	"errors"
	"runtime/debug"
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/lexer"
	"github.com/jeanlazarou/layer/pkg/parser"
)

// run executes source with logs collected (not printed) and returns the
// interpreter so tests can inspect logs.
func run(t *testing.T, source string) (interface{}, *Interpreter, error) {
	t.Helper()
	tokens, err := lexer.Tokenize(source)
	if err != nil {
		return nil, nil, err
	}
	program, err := parser.Parse(tokens)
	if err != nil {
		return nil, nil, err
	}
	interp := NewInterpreter()
	interp.LogSink = nil
	result, err := interp.Execute(program)
	return result, interp, err
}

func mustFail(t *testing.T, source, wantInError string) error {
	t.Helper()
	_, _, err := run(t, source)
	if err == nil {
		t.Fatalf("expected an error containing %q, got none", wantInError)
	}
	if !strings.Contains(err.Error(), wantInError) {
		t.Fatalf("expected an error containing %q, got: %v", wantInError, err)
	}
	return err
}

// ── String interpolation ──────────────────────────────────────────────────────

func TestInterpolation(t *testing.T) {
	cases := []struct {
		name, source, want string
	}{
		{"variable", `let n = 5 in "n is {n}"`, "n is 5"},
		{"expression", `"sum: {1 + 2}"`, "sum: 3"},
		{"call", "@layers [core]\n@layer core {\n fn sq(x) = x * x\n}\n\"sq(4) = {sq(4)}\"", "sq(4) = 16"},
		{"record inside", `"r: {{a: 1}}"`, "r: {a: 1}"},
		{"list shows nested strings quoted", `"l: {['a', 'b']}"`, `l: ["a", "b"]`},
		{"space after brace is literal", `"{ }"`, "{ }"},
		{"json-like stays literal", `"{\"a\": 1}"`, `{"a": 1}`},
		{"escaped brace", `"\{n}"`, "{n}"},
		{"single quotes never interpolate", `let n = 1 in '{n}'`, "{n}"},
		{"single-quoted string inside", `"x{str_concat('y', '!')}z"`, "xy!z"},
		{"quote right after brace is literal", `"{'y'}"`, "{'y'}"},
		{"several parts", `let a = 1 in let b = 2 in "{a}+{b}={a + b}"`, "1+2=3"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, _, err := run(t, c.source)
			if err != nil {
				t.Fatalf("error: %v", err)
			}
			if got != c.want {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
}

func TestInterpolationErrors(t *testing.T) {
	mustFail(t, `"{1 +}"`, "parser error")
	mustFail(t, `"{abc"`, "missing '}'")
	mustFail(t, `"{f("x")}"`, "write strings with single quotes")
	mustFail(t, "match \"a\" with\n| \"{x}\" -> 1", "cannot contain")

	// Errors inside an interpolation point at their real position.
	err := mustFail(t, "let s =\n  \"value: {missing}\" in s", "undefined name 'missing'")
	if !strings.Contains(err.Error(), "at 2:12") {
		t.Errorf("expected position 2:12, got %v", err)
	}
}

// ── if / then / else ──────────────────────────────────────────────────────────

func TestIfExpression(t *testing.T) {
	source := `
	@layers [core]
	@layer core {
		fn sign(n) = if n < 0 then "negative" else if n == 0 then "zero" else "positive"
	}
	[sign(-3), sign(0), sign(7)]
	`
	got := mustExecute(t, source)
	if ShowNested(got) != `["negative", "zero", "positive"]` {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestIfOnlyEvaluatesTakenBranch(t *testing.T) {
	got, _, err := run(t, `if true then 1 else 1 / "boom"`)
	if err != nil || got != int64(1) {
		t.Errorf("got %v, %v", got, err)
	}
}

func TestIfConditionMustBeBoolean(t *testing.T) {
	mustFail(t, `if 1 then 2 else 3`, "if condition must be a boolean, got integer")
}

func TestTrailingTokensAfterMainExpressionAreAnError(t *testing.T) {
	mustFail(t, "1 + 1\n2", "unexpected NUMBER after the main expression")
}

func TestIfRequiresElse(t *testing.T) {
	mustFail(t, `if true then 1`, "expected 'else'")
}

// ── Static checks ─────────────────────────────────────────────────────────────

func TestCheckFindsUndefinedNamesInUnexecutedCode(t *testing.T) {
	// g is never called, but its typo is still reported before running.
	err := mustFail(t, `
	@layers [core]
	@layer core {
		fn f(x) = x
		fn g(x) = fff(x)
	}
	f(1)
	`, "undefined name 'fff'")
	var cerr *CheckError
	if !errors.As(err, &cerr) {
		t.Fatalf("expected a *CheckError, got %T", err)
	}
}

func TestCheckReportsEveryIssue(t *testing.T) {
	_, _, err := run(t, "@layers [core]\n@layer core {\n fn a() = x1\n fn b() = x2\n}\nx3")
	var cerr *CheckError
	if !errors.As(err, &cerr) {
		t.Fatalf("expected a *CheckError, got %v", err)
	}
	if len(cerr.Issues) != 3 {
		t.Fatalf("expected 3 issues, got %v", cerr.Issues)
	}
	for idx, line := range []int{3, 4, 6} {
		if cerr.Issues[idx].Line != line {
			t.Errorf("issue %d: line %d, want %d", idx, cerr.Issues[idx].Line, line)
		}
	}
}

func TestCheckScopesHaveNoFalsePositives(t *testing.T) {
	// Parameters, let bindings, lambda params, list/record pattern
	// bindings, guards, partial-application holes, and recursion.
	source := `
	@layers [core]
	@layer core {
		fn sum(l) =
			match l with
			| []           -> 0
			| [h, ...rest] when h > 0 -> h + sum(rest)
			| [_, ...rest] -> sum(rest)
		fn name_of(p) =
			match p with
			| {name: n} -> n
		fn add(a, b) = a + b
		fn go(xs) =
			let add1 = add(1, ?) in
			let f = λ(x) -> add1(x) * 2 in
			map(f, xs)
	}
	[sum([1, -2, 3]), name_of({name: "x"}), go([1, 2])]
	`
	got := mustExecute(t, source)
	if ShowNested(got) != `[4, "x", [4, 6]]` {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestCheckLetIsNotRecursive(t *testing.T) {
	mustFail(t, `let x = x + 1 in x`, "undefined name 'x'")
}

func TestCheckQualifiedReferences(t *testing.T) {
	mustFail(t, "@layers [core]\n@layer core {\n fn f(x) = x\n}\ncore.g(1)", "'core.g' is not defined")
	mustFail(t, "@layers [core]\nnope.f(1)", "undefined name 'nope' (not a local value or a layer)")
	mustFail(t, "@layers [core]\n@layer hidden {\n fn f() = 1\n}\nhidden.f()", "layer 'hidden' is not active")
	mustFail(t, "@layers [core]\n@layer core {\n fn f(x) = data.Some(x)\n}\nf(1)", "layer 'data' is not active")
}

func TestCheckExplainsMissingBuiltinLayer(t *testing.T) {
	mustFail(t, "@layers [core]\nlog(1)", "provided by the 'debug' layer, which is not in @layers")
}

func TestCheckPurityInUnexecutedBranch(t *testing.T) {
	// The impure call sits in a branch that never runs; the static check
	// still rejects it.
	mustFail(t, `
	@layers [core, debug]
	@layer core {
		fn f(x) = if x > 100 then log(x) else x
	}
	f(1)
	`, "purity violation: pure layer 'core' cannot call 'log'")
}

func TestCheckSeesSetVar(t *testing.T) {
	tokens, _ := lexer.Tokenize("@layers [core]\nnum * 2")
	program, _ := parser.Parse(tokens)
	interp := NewInterpreter()
	interp.SetVar("num", int64(21))
	got, err := interp.Execute(program)
	if err != nil || got != int64(42) {
		t.Errorf("got %v, %v", got, err)
	}
}

// ── Layer activation ──────────────────────────────────────────────────────────

func TestDeclaredButUnlistedLayerIsInactive(t *testing.T) {
	// LANGUAGE_SPEC: "You can define layers in @layer blocks but they're
	// only active if listed in @layers [...]".
	source := `
	@layers [core]
	@layer core {
		fn greet() = "core"
	}
	@layer loud {
		fn greet() = "LOUD"
	}
	greet()
	`
	if got := mustExecute(t, source); got != "core" {
		t.Errorf("hidden layer should not override: got %v", got)
	}
	mustFail(t, strings.Replace(source, "greet()\n\t", "loud.greet()\n\t", 1), "layer 'loud' is not active")
}

func TestWithoutDirectiveAllDeclaredLayersAreActive(t *testing.T) {
	source := `
	@layer core {
		fn greet() = "core"
	}
	@layer loud {
		fn greet() = "LOUD"
	}
	greet()
	`
	if got := mustExecute(t, source); got != "LOUD" {
		t.Errorf("got %v", got)
	}
}

// ── Runtime errors ────────────────────────────────────────────────────────────

func TestOperatorErrorsHavePositionsAndTrace(t *testing.T) {
	_, _, err := run(t, "@layers [core]\n@layer core {\n fn inner(x) = x + 1\n fn outer(x) = inner(x)\n}\nouter(\"a\")")
	var rerr *RuntimeError
	if !errors.As(err, &rerr) {
		t.Fatalf("expected *RuntimeError, got %v", err)
	}
	if rerr.Line != 3 || rerr.Column != 18 {
		t.Errorf("position %d:%d, want 3:18", rerr.Line, rerr.Column)
	}
	if !strings.Contains(rerr.Message, "operator + needs two numbers or two strings, got string and integer") {
		t.Errorf("message: %s", rerr.Message)
	}
	if rerr.TraceString() != "core.inner ← core.outer" {
		t.Errorf("trace: %s", rerr.TraceString())
	}
}

func TestRecursionTraceIsCollapsed(t *testing.T) {
	_, _, err := run(t, "@layers [core]\n@layer core {\n fn down(n) = if n == 0 then 1 / \"x\" else down(n - 1)\n}\ndown(5)")
	var rerr *RuntimeError
	if !errors.As(err, &rerr) {
		t.Fatalf("expected *RuntimeError, got %v", err)
	}
	if rerr.TraceString() != "core.down (×6)" {
		t.Errorf("trace: %s", rerr.TraceString())
	}
}

func TestOpenRecursionTraceIsCompressed(t *testing.T) {
	_, _, err := run(t, `
	@layers [core, debug]
	@layer core {
		fn fact(n) = if n == 0 then 1 / "x" else n * fact(n - 1)
	}
	@layer debug {
		fn fact(n) = let _ = log(n) in core.fact(n)
	}
	let r = fact(3) in r
	`)
	var rerr *RuntimeError
	if !errors.As(err, &rerr) {
		t.Fatalf("expected *RuntimeError, got %v", err)
	}
	if got := rerr.TraceString(); got != "(core.fact ← debug.fact) ×4" {
		t.Errorf("trace: %s", got)
	}
}

func TestArityErrorNamesTheFunction(t *testing.T) {
	mustFail(t, "@layers [core]\n@layer core {\n fn f(a, b) = a\n}\nf(1)", "core.f expects 2 arguments, got 1")
}

func TestRunawayRecursionIsAnError(t *testing.T) {
	tokens, _ := lexer.Tokenize("@layers [core]\n@layer core {\n fn loop(n) = loop(n + 1)\n}\nloop(0)")
	program, _ := parser.Parse(tokens)
	interp := NewInterpreter()
	interp.MaxCallDepth = 500
	_, err := interp.Execute(program)
	if err == nil || !strings.Contains(err.Error(), "maximum call depth (500) exceeded") {
		t.Errorf("got %v", err)
	}
}

// fallback skips a layer that fails, but not for this error: each waiting call
// would go as deep again, and the program would never end.
func TestFallbackStopsOnRunawayRecursion(t *testing.T) {
	for _, body := range []string{"g(n + 1)", "map(g, [n + 1])", "(λ(x) -> g(x))(n + 1)", "g(g(n + 1))"} {
		tokens, _ := lexer.Tokenize(`@layers [core, a, b, data] blend: {f: fallback}
	@layer core {
		fn f(n) = g(n)
		fn g(n) = 0
	}
	@layer a { fn g(n) = f(n + 1) }
	@layer b { fn f(n) = ` + body + ` }
	f(1)`)
		program, err := parser.Parse(tokens)
		if err != nil {
			t.Fatalf("%s: %v", body, err)
		}
		interp := NewInterpreter()
		interp.MaxCallDepth = 60
		interp.LogSink = func(line string) { t.Fatalf("%s: a layer was skipped: %s", body, line) }
		_, err = interp.Execute(program)
		if err == nil || !strings.Contains(err.Error(), "maximum call depth (60) exceeded") {
			t.Errorf("%s: got %v", body, err)
		}
	}
}

// ── Output ────────────────────────────────────────────────────────────────────

func TestLogsAreCollected(t *testing.T) {
	_, interp, err := run(t, `
	@layers [core, debug]
	@layer debug {
		fn double(x) = let _ = log("double({x})") in x * 2
	}
	let _ = print("start") in
	trace("double", double)(21)
	`)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"start", "[TRACE] double(21) called", "[INFO] double(21)", "[TRACE] double(21) = 42"}
	if strings.Join(interp.Logs(), "|") != strings.Join(want, "|") {
		t.Errorf("logs:\n got %q\nwant %q", interp.Logs(), want)
	}
}

func TestLogsArePerInterpreter(t *testing.T) {
	source := "@layers [core, debug]\nlet _ = log(1) in length(get_logs())"
	for i := 0; i < 2; i++ {
		got, _, err := run(t, source)
		if err != nil || got != int64(1) {
			t.Fatalf("run %d: got %v, %v (logs leaked between runs?)", i, got, err)
		}
	}
}

// ── Built-ins accept any function ─────────────────────────────────────────────

func TestHigherOrderBuiltinsAcceptBuiltins(t *testing.T) {
	got := mustExecute(t, `map(to_string, [1, 2])`)
	if ShowNested(got) != `["1", "2"]` {
		t.Errorf("map: got %s", ShowNested(got))
	}
	got = mustExecute(t, `compose(str_length, to_string)(12345)`)
	if got != int64(5) {
		t.Errorf("compose: got %v", got)
	}
	got = mustExecute(t, `const(7)("ignored")`)
	if got != int64(7) {
		t.Errorf("const: got %v", got)
	}
}

// ── Display ───────────────────────────────────────────────────────────────────

func TestShow(t *testing.T) {
	cases := []struct {
		val  interface{}
		want string
	}{
		{"top-level string", "top-level string"},
		{[]interface{}{int64(1), "a", 2.5, true}, `[1, "a", 2.5, true]`},
		{map[string]interface{}{"b": int64(2), "a": "x"}, `{a: "x", b: 2}`},
		{map[string]interface{}{"type": "Some", "value": "v"}, `Some("v")`},
		{map[string]interface{}{"type": "None"}, "None"},
		{nil, "nil"},
	}
	for _, c := range cases {
		if got := Show(c.val); got != c.want {
			t.Errorf("Show(%#v) = %q, want %q", c.val, got, c.want)
		}
	}
}

func TestUIRenderEscapesAndSortsAttributes(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, ui]
	view({title: "a < b & \"c\"", children: [button({on_click: {set: "x<1"}, label: "go"})]})
	`)
	xml := Show(got)
	// Messages are written as JSON so the runtime can send them back exactly.
	want := "<view title=\"a &lt; b &amp; &#34;c&#34;\">\n  <button label=\"go\" on_click=\"{&#34;set&#34;:&#34;x&lt;1&#34;}\" />\n</view>"
	if xml != want {
		t.Errorf("got:\n%s\nwant:\n%s", xml, want)
	}
}

// ── Blend modes × recursion ───────────────────────────────────────────────────

// Combining modes apply once per outermost call: recursion inside a
// participating layer stays in that layer. (Before this rule, the chain was
// re-applied at every level and f(2) below was 110.)
func TestChainAppliesOncePerOuterCall(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, scale] blend: chain
	@layer core {
		fn f(n) = if n == 0 then 0 else 1 + f(n - 1)
	}
	@layer scale {
		fn f(x) = x * 10
	}
	f(2)
	`)
	if got != int64(20) {
		t.Errorf("got %v, want 20", got)
	}
}

// A call from a function that is not itself being combined (here core.twice)
// starts a fresh chain each time.
func TestChainCalledFromAnotherFunctionAppliesEachTime(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, scale] blend: chain
	@layer core {
		fn f(n) = if n == 0 then 0 else 1 + f(n - 1)
		fn twice(n) = [f(n), f(n + 1)]
	}
	@layer scale {
		fn f(x) = x * 10
	}
	twice(2)
	`)
	if ShowNested(got) != "[20, 30]" {
		t.Errorf("got %s, want [20, 30]", ShowNested(got))
	}
}

func TestCollectWithRecursionStaysInEachLayer(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, audit] blend: collect
	@layer core {
		fn count(n) = if n == 0 then 0 else 1 + count(n - 1)
	}
	@layer audit {
		fn count(n) = "audit {n}"
	}
	count(3)
	`)
	if ShowNested(got) != `["audit 3", 3]` {
		t.Errorf("got %s", ShowNested(got))
	}
}

// Override keeps open recursion: that is what lets a wrapping layer see
// every recursive step.
func TestOverrideKeepsOpenRecursion(t *testing.T) {
	_, interp, err := run(t, `
	@layers [core, debug]
	@layer core {
		fn f(n) = if n == 0 then 0 else 1 + f(n - 1)
	}
	@layer debug {
		fn f(n) = let _ = log(n) in core.f(n)
	}
	f(2)
	`)
	if err != nil {
		t.Fatal(err)
	}
	if len(interp.Logs()) != 3 {
		t.Errorf("expected a log line per recursion level, got %q", interp.Logs())
	}
}

// ── Per-function blend modes ──────────────────────────────────────────────────

func TestPerFunctionBlendModes(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, data, cache, audit] blend: {fetch: fallback, notify: collect}
	@layer core {
		fn fetch(k) = data.Some("db:{k}")
		fn notify(msg) = "core {msg}"
		fn name() = "core"
	}
	@layer cache {
		fn fetch(k) = data.None()
	}
	@layer audit {
		fn notify(msg) = "audit {msg}"
		fn name() = "audit"
	}
	[data.unwrap(fetch("a"), "?"), notify("x"), name()]
	`)
	// fetch: cache misses, core answers. notify: both run, top first.
	// name: not listed, so the default (override) applies.
	if ShowNested(got) != `["db:a", ["audit x", "core x"], "audit"]` {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestBlendMapDefaultWithException(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, loud] blend: {_: collect, greet: override}
	@layer core {
		fn greet() = "hi"
		fn tag() = "core"
	}
	@layer loud {
		fn greet() = "HI"
		fn tag() = "loud"
	}
	[greet(), tag()]
	`)
	if ShowNested(got) != `["HI", ["loud", "core"]]` {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestBlendEntryForUnknownFunctionIsReported(t *testing.T) {
	err := mustFail(t, "@layers [core] blend: {fecth: fallback}\n@layer core {\n fn fetch(k) = k\n}\nfetch(1)",
		"blend mode given for 'fecth', but no layer defines a function with that name")
	var cerr *CheckError
	if !errors.As(err, &cerr) || cerr.Issues[0].Line != 1 || cerr.Issues[0].Column != 24 {
		t.Errorf("expected a check error at 1:24, got %v", err)
	}
}

func TestBlendEntryForFunctionInHiddenLayerIsAllowed(t *testing.T) {
	got := mustExecute(t, `
	@layers [core] blend: {extra: collect}
	@layer core {
		fn main() = 1
	}
	@layer hidden {
		fn extra() = 2
	}
	main()
	`)
	if got != int64(1) {
		t.Errorf("got %v", got)
	}
}

// ── Records: field access and update ─────────────────────────────────────────

func TestRecordFieldAccess(t *testing.T) {
	got := mustExecute(t, `
	@layers [core]
	@layer core {
		fn area(r) = r.w * r.h
		fn inner(o) = o.box.w
	}
	let p = {name: "Ada", box: {w: 2, h: 3}} in
	[p.name, area(p.box), inner(p), {x: 1}.x, "{p.name} {p.box.h}"]
	`)
	if ShowNested(got) != `["Ada", 6, 2, 1, "Ada 3"]` {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestLocalNameShadowsLayerInFieldAccess(t *testing.T) {
	got := mustExecute(t, `
	@layers [core, data]
	@layer core {
		fn size(data) = data.count
	}
	[size({count: 3}), data.unwrap(data.Some(1), 0)]
	`)
	if ShowNested(got) != "[3, 1]" {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestRecordFieldErrors(t *testing.T) {
	mustFail(t, `let p = {name: "Ada"} in p.nmae`, "the record has no field 'nmae' (fields: name)")
	mustFail(t, `let n = 3 in n.x`, "cannot read field 'x' of integer")
}

func TestRecordUpdate(t *testing.T) {
	got := mustExecute(t, `
	@layers [core]
	@layer core {
		fn inc(m) = {m | count: m.count + m.step}
	}
	let m = {count: 1, step: 2} in
	[inc(m), m, {inc(m) | step: 0}]
	`)
	// The original record is unchanged: updates return a copy.
	if ShowNested(got) != "[{count: 3, step: 2}, {count: 1, step: 2}, {count: 3, step: 0}]" {
		t.Errorf("got %s", ShowNested(got))
	}
}

func TestRecordUpdateErrors(t *testing.T) {
	mustFail(t, `let m = {count: 1} in {m | cuont: 2}`, "cannot update field 'cuont': the record has no such field (fields: count)")
	mustFail(t, `let m = [1] in {m | a: 2}`, "only records can be updated")
	mustFail(t, `let m = {a: 1} in {m | }`, "needs at least one field")
	mustFail(t, `let m = {a: 1} in {m a: 2}`, "expected '|' in record update")
	mustFail(t, `{a: 1, a: 2}`, "field 'a' is given twice")
}

func TestRecordUpdateIsChecked(t *testing.T) {
	mustFail(t, `{nope | a: 1}`, "undefined name 'nope'")
	mustFail(t, `let m = {a: 1} in {m | a: missing}`, "undefined name 'missing'")
}

// ── Apps and plain data ───────────────────────────────────────────────────────

func TestDataRoundTripKeepsIntegersAndFloats(t *testing.T) {
	value := map[string]interface{}{
		"n": int64(3), "f": 3.0, "g": 2.5, "s": "a\"b", "b": true, "none": nil,
		"list": []interface{}{int64(1), map[string]interface{}{"x": 1e21}},
	}
	encoded, err := EncodeData(value)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(encoded, `"f":3.0`) || !strings.Contains(encoded, `"n":3`) {
		t.Errorf("encoding %s", encoded)
	}
	decoded, err := DecodeData(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if ShowNested(decoded) != ShowNested(value) {
		t.Errorf("round trip: %s != %s", ShowNested(decoded), ShowNested(value))
	}
	if _, isFloat := decoded.(map[string]interface{})["f"].(float64); !isFloat {
		t.Errorf("3.0 should decode as a float")
	}
	if _, err := DecodeData("{} extra"); err == nil {
		t.Error("trailing content should be rejected")
	}
}

func TestCheckDataNamesTheOffendingPart(t *testing.T) {
	fn := &Closure{Params: []string{"x"}}
	err := CheckData(map[string]interface{}{"items": []interface{}{int64(1), fn}}, "model")
	if err == nil || !strings.Contains(err.Error(), "model.items[1] is a function") {
		t.Errorf("got %v", err)
	}
}

func TestUIConstructorsArePure(t *testing.T) {
	// A pure custom layer can build UI: rendering is the runtime's effect.
	got := mustExecute(t, `
	@layers [core, ui, panels]
	@layer panels {
		fn card(title) = view({title: title, children: [text("hi"), button({label: "x", on_click: "x"})]})
	}
	card("t")
	`)
	if _, ok := got.(*UIComponent); !ok {
		t.Errorf("got %T", got)
	}
}

func TestHandlerProps(t *testing.T) {
	mustFail(t, "@layers [core, ui]\nbutton({label: \"a\", on_click: λ(x) -> x})", "on_click must be a message (plain data): on_click is a function")
	mustFail(t, "@layers [core, ui]\ninput({on_input: 3})", "on_input must be a string tag")
	mustFail(t, "@layers [core, ui]\nbutton({onclick: \"inc()\"})", "onclick code strings were removed")
	mustFail(t, "@layers [core, ui]\nbutton({on_click: \"inc\", target: \"display\"})", "target was removed")
}

func TestXYPad(t *testing.T) {
	// The rendered props are complete: default ranges and steps are filled in,
	// step sets both axes unless x_step / y_step say otherwise.
	got := Show(mustExecute(t, `
	@layers [core, ui]
	xy_pad({x: 3, y: 0.5, x_range: [-50, 50], step: 1, y_step: 0.25, on_change: "size"})
	`))
	want := `<xy_pad on_change="&#34;size&#34;" x="3" x_range="[-50, 50]" x_step="1" y="0.5" y_range="[0, 1]" y_step="0.25" />`
	if got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	got = Show(mustExecute(t, "@layers [core, ui]\nxy_pad({x: 0, y: 0, x_range: [0, 1000], y_range: [1, 10]})"))
	if !strings.Contains(got, `x_step="10"`) || !strings.Contains(got, `y_step="0.01"`) {
		t.Errorf("default steps: %s", got)
	}

	const ui = "@layers [core, ui]\n"
	mustFail(t, ui+`xy_pad({y: 1})`, "xy_pad: x is missing")
	mustFail(t, ui+`xy_pad({x: "1", y: 1})`, "xy_pad: x must be a number, got string")
	mustFail(t, ui+`xy_pad({x: 1, y: 1, x_range: [5, 5]})`, "x_range must be [low, high] with low < high, got [5, 5]")
	mustFail(t, ui+`xy_pad({x: 1, y: 1, y_range: 10})`, "y_range must be [low, high]")
	mustFail(t, ui+`xy_pad({x: 1, y: 1, step: 0})`, "step must be a positive number, got 0")
	mustFail(t, ui+`xy_pad({x: 1, y: 1, on_change: {pad: 1}})`, "on_change must be a string tag — dragging sends the message {tag: {x: …, y: …}}, got record")
	mustFail(t, ui+`xy_pad({x: 1, y: 1, range: [0, 9]})`, "xy_pad: unknown prop 'range'")
}

func TestAppValidation(t *testing.T) {
	src := func(spec string) string {
		return "@layers [core, ui]\n@layer core {\n fn init() = {n: 0}\n fn update(msg, m) = m\n fn page(m) = text(\"x\")\n}\napp(" + spec + ")"
	}
	if _, ok := mustExecute(t, src("{init: init(), update: update, view: page}")).(*App); !ok {
		t.Error("expected an app")
	}
	mustFail(t, src("{init: init, update: update, view: page}"), "did you mean init()?")
	mustFail(t, src("{init: init(), update: update}"), "missing view")
	mustFail(t, src("{init: init(), update: 1, view: page}"), "app update must be a function")
	mustFail(t, src("{init: init(), update: update, view: page, extra: 1}"), "unknown app field 'extra'")
	mustFail(t, src("{init: {f: page}, update: update, view: page}"), "app init must be plain data: init.f is a function")
}

// Many nested expressions in the function that never ends: Go's stack must
// not be exhausted before the depth limit (Go would stop the whole process).
// Both are ten times smaller here, for a test that needs little memory.
func TestRunawayRecursionOfALargeFunction(t *testing.T) {
	defer debug.SetMaxStack(debug.SetMaxStack(100_000_000))
	body := "f(n + 1)"
	for k := 0; k < 5; k++ {
		body = "(let a = 1 in (0 + (if true then " + body + " else 0)))"
	}
	tokens, _ := lexer.Tokenize("@layer core { fn f(n) = " + body + " }\nf(1)")
	program, _ := parser.Parse(tokens)
	interp := NewInterpreter()
	interp.MaxCallDepth = 10000
	_, err := interp.Execute(program)
	if err == nil || !strings.Contains(err.Error(), "maximum call depth (10000) exceeded") {
		t.Errorf("got %v", err)
	}
}

func TestListedLayerMustExist(t *testing.T) {
	mustFail(t, "@layers [core, sael]\n@layer sale { fn f() = 1 }\n1", "1:16: there is no layer 'sael'")
	mustFail(t, "@layers [core, sael if false]\n1", "1:16: there is no layer 'sael'")
	for _, source := range []string{
		"@layers [core, debug, ui, data]\n1", // they come with the language
		"@layers [core, sale if false]\n@layer sale { fn f() = 1 }\n1",
		"@layers [core, sale]\n@layer sale { }\n1",
	} {
		if _, _, err := run(t, source); err != nil {
			t.Errorf("%s: %v", source, err)
		}
	}
}

func TestFunctionDefinedTwice(t *testing.T) {
	mustFail(t, "@layer core {\n fn f(a) = 1\n fn f(a) = 2\n}\nf(1)", "'core.f' is already defined at line 2")
	mustFail(t, "@layer core { fn f(a) = 1 }\n@layer core { fn f(a) = 2 }\nf(1)", "'core.f' is already defined at line 1")
	v, _, err := run(t, "@layer core { fn f(a) = 1 }\n@layer top { fn f(a) = core.f(a) + 1 }\nf(1)")
	if err != nil || v != int64(2) {
		t.Errorf("two layers can define the same function: %v, %v", v, err)
	}
	// Replacing a built-in one is not defining it twice.
	if _, _, err := run(t, "@layers [core, debug]\n@layer debug { fn log(m) = m }\nlog(1)"); err != nil {
		t.Error(err)
	}
}

// Without @layers, a debug layer has its functions too.
func TestBuiltinLayerWithoutADirective(t *testing.T) {
	v, interp, err := run(t, "@layer core { fn f(n) = n }\n@layer debug { fn f(n) = let _ = log(n) in core.f(n) }\nf(1)")
	if err != nil {
		t.Fatal(err)
	}
	if v != int64(1) || strings.Join(interp.Logs(), "|") != "[INFO] 1" {
		t.Errorf("got %v, logs %q", v, interp.Logs())
	}
	mustFail(t, "log(1)", "which is not in @layers")
}

func TestLogTakesOneValue(t *testing.T) {
	mustFail(t, "@layers [core, debug]\nlog(1, 2)", "log expects 1 argument (value), got 2")
}

// Fields are evaluated in source order: Go's maps would give a random one,
// so many fields make a wrong order all but certain to show.
func TestRecordFieldsAreEvaluatedInOrder(t *testing.T) {
	const fields = `f: log("1"), b: log("2"), d: log("3"), a: log("4"), e: log("5"), c: log("6")`
	for _, source := range []string{"{" + fields + "}", "let r = {a: 0, b: 0, c: 0, d: 0, e: 0, f: 0} in {r | " + fields + "}"} {
		_, interp, err := run(t, "@layers [core, debug]\n"+source)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(interp.Logs(), " "); got != "[INFO] 1 [INFO] 2 [INFO] 3 [INFO] 4 [INFO] 5 [INFO] 6" {
			t.Errorf("%s: %s", source, got)
		}
	}
	mustFail(t, `{f: 1 + "", b: 1 - "", d: 1 - "", a: 1 - "", e: 1 - "", c: 1 - ""}`, "operator + needs")
}

func TestInspectSortsKeys(t *testing.T) {
	_, interp, err := run(t, "@layers [core, debug]\ninspect({f: 1, b: 1, d: 1, a: 1, e: 1, c: 1})")
	if err != nil || !strings.Contains(interp.Logs()[0], "keys: [a b c d e f]") {
		t.Errorf("%v, %q", err, interp.Logs())
	}
}

func TestFilterNeedsABoolean(t *testing.T) {
	mustFail(t, "filter(λ(x) -> x, [1, 2])", "the function given to filter must return a boolean, got integer")
}

// Whatever the order of Go's maps, a shape reports the same mistake.
func TestShapeErrorsAreStable(t *testing.T) {
	for i := 0; i < 20; i++ {
		mustFail(t, `@layers [core, ui]
circle({zz: 1, yy: 1, xx: 1})`, "unknown field 'xx'")
		mustFail(t, `@layers [core, ui]
circle({x: "a", y: "a", hue: "a"})`, "x must be a number")
	}
}
