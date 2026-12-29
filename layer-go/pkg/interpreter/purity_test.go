package interpreter

import (
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/lexer"
	"github.com/jeanlazarou/layer/pkg/parser"
)

// executeExpectError runs source and returns the runtime error, failing the
// test if execution unexpectedly succeeds.
func executeExpectError(t *testing.T, source string) error {
	t.Helper()
	tokens, err := lexer.Tokenize(source)
	if err != nil {
		t.Fatalf("tokenize error: %v", err)
	}
	program, err := parser.Parse(tokens)
	if err != nil {
		t.Fatalf("parse error: %v", err)
	}
	interp := NewInterpreter()
	result, err := interp.Execute(program)
	if err == nil {
		t.Fatalf("expected an error, got result: %v", result)
	}
	return err
}

func TestPureLayerCannotCallQualifiedImpure(t *testing.T) {
	source := `
	@layers [core, debug, logic]
	@layer logic {
	  fn compute(x) =
	    let _ = debug.log("computing") in
	      x * 2
	}
	compute(5)
	`
	err := executeExpectError(t, source)
	if !strings.Contains(err.Error(), "purity violation") || !strings.Contains(err.Error(), "debug.log") {
		t.Errorf("expected purity violation mentioning debug.log, got: %v", err)
	}
}

func TestPureLayerCannotCallUnqualifiedImpure(t *testing.T) {
	// log is only defined in the impure debug layer, so calling it
	// unqualified from a pure layer is an explicit effect.
	source := `
	@layers [core, debug, logic]
	@layer logic {
	  fn compute(x) =
	    let _ = log("computing") in
	      x * 2
	}
	compute(5)
	`
	err := executeExpectError(t, source)
	if !strings.Contains(err.Error(), "purity violation") {
		t.Errorf("expected purity violation, got: %v", err)
	}
}

func TestPureLayerCannotCallDataIO(t *testing.T) {
	source := `
	@layers [core, data, logic]
	@layer logic {
	  fn load() = data.read_file("input.txt")
	}
	load()
	`
	err := executeExpectError(t, source)
	if !strings.Contains(err.Error(), "purity violation") || !strings.Contains(err.Error(), "data.read_file") {
		t.Errorf("expected purity violation mentioning data.read_file, got: %v", err)
	}
}

func TestImpureAnnotationAllowsEffects(t *testing.T) {
	source := `
	@layers [core, debug, logging]
	@layer<impure> logging {
	  fn compute(x) =
	    let _ = debug.log("computing") in
	      x * 2
	}
	compute(5)
	`
	if result := mustExecute(t, source); result != int64(10) {
		t.Errorf("expected 10, got %v", result)
	}
}

func TestPureLayerCanUseOptionConstructors(t *testing.T) {
	// data.Some / data.None construct values without performing I/O, so
	// they are pure exceptions inside the impure data layer.
	source := `
	@layers [core, data, logic]
	@layer logic {
	  fn find(x) =
	    match x with
	    | 0 -> data.None()
	    | n -> data.Some(n)
	}
	data.unwrap(find(7), 0)
	`
	if result := mustExecute(t, source); result != int64(7) {
		t.Errorf("expected 7, got %v", result)
	}
}

func TestOpenRecursionThroughImpureWrapperIsAllowed(t *testing.T) {
	// core is pure and recurses unqualified; the impure debug layer
	// intercepts each recursive call. The interception is the outer
	// program's choice, not an effect requested by core, so it is legal.
	source := `
	@layers [core, debug]
	@layer core {
	  fn fib(n) =
	    match n with
	    | 0 -> 0
	    | 1 -> 1
	    | n -> fib(n - 1) + fib(n - 2)
	}
	@layer<impure> debug {
	  fn fib(n) =
	    let _ = log("fib({n})") in
	      core.fib(n)
	}
	fib(6)
	`
	if result := mustExecute(t, source); result != int64(8) {
		t.Errorf("expected 8, got %v", result)
	}
}

func TestTopLevelCodeIsUnrestricted(t *testing.T) {
	source := `
	@layers [core, debug]
	let _ = debug.log("hello from top level") in
	  42
	`
	if result := mustExecute(t, source); result != int64(42) {
		t.Errorf("expected 42, got %v", result)
	}
}

func TestCoreCannotBeMarkedImpure(t *testing.T) {
	source := `
	@layers [core]
	@layer<impure> core {
	  fn f() = 1
	}
	f()
	`
	err := executeExpectError(t, source)
	if !strings.Contains(err.Error(), "core layer is always pure") {
		t.Errorf("expected core-purity error, got: %v", err)
	}
}

func TestBuiltinImpureLayerCannotBeMarkedPure(t *testing.T) {
	source := `
	@layers [core, debug]
	@layer<pure> debug {
	  fn f() = 1
	}
	f()
	`
	err := executeExpectError(t, source)
	if !strings.Contains(err.Error(), "always impure") {
		t.Errorf("expected fixed-impurity error, got: %v", err)
	}
}

func TestExplicitPureAnnotationEnforced(t *testing.T) {
	source := `
	@layers [core, debug, logic]
	@layer<pure> logic {
	  fn compute(x) =
	    let _ = debug.log("nope") in
	      x
	}
	compute(1)
	`
	err := executeExpectError(t, source)
	if !strings.Contains(err.Error(), "purity violation") {
		t.Errorf("expected purity violation, got: %v", err)
	}
}

func TestPureLayerCanReceiveAnEffect(t *testing.T) {
	// What counts is where log is written, not who calls the function.
	const layers = "@layers [core, debug, top]\n" +
		"@layer core { fn twice(f, x) = f(f(x)) fn keep(f, x) = λ(y) -> f(x + y) }\n" +
		"@layer<impure> top { fn go(x) = twice(λ(y) -> log(y + 1), x) }\n"
	for _, main := range []string{
		"twice(λ(x) -> log(x + 1), 1)",
		"twice(λ(x) -> debug.log(x + 1), 1)",
		"twice(λ(x) -> (λ(y) -> log(y + 1))(x), 1)",
		"let f = λ(x) -> log(x + 1) in twice(λ(x) -> f(x), 1)",
		"go(1)",
		"keep(λ(x) -> log(x), 1)(2)",
		"twice(log, 3)",
	} {
		if result := mustExecute(t, layers+main); result != int64(3) {
			t.Errorf("%s: expected 3, got %v", main, result)
		}
	}
	// A λ written in a pure layer is code of this layer.
	err := executeExpectError(t, "@layers [core, debug]\n@layer core { fn make() = λ(x) -> log(x) }\nmake()(1)")
	if !strings.Contains(err.Error(), "check error at 2:35: purity violation") {
		t.Errorf("got %v", err)
	}
}

func TestPureLayerCanCallPureLayer(t *testing.T) {
	source := `
	@layers [core, validation]
	@layer core {
	  fn calculate(x, y) = x + y
	}
	@layer validation {
	  fn safe_calculate(x, y) = core.calculate(x, y)
	}
	safe_calculate(2, 3)
	`
	if result := mustExecute(t, source); result != int64(5) {
		t.Errorf("expected 5, got %v", result)
	}
}

// ── The ui layer is pure ──────────────────────────────────────────────────────

func TestPureLayersCanUseTheUILayer(t *testing.T) {
	// undo wraps the page and the update of an app: no effect, no mark.
	source := `
	@layers [core, ui, undo]
	@layer core { fn title() = name() }
	@layer ui {
		fn name() = "a"
		fn page(n) = text("{title()} {n}")
	}
	@layer undo { fn page(m) = column([ui.page(m.now), button({label: "Undo", on_click: "undo"})]) }
	render(page({now: 1, past: []}))
	`
	got, _, err := run(t, source)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got.(string), `<text content="a 1" />`) {
		t.Errorf("got %v", got)
	}
}

func TestUILayerIsAlwaysPure(t *testing.T) {
	for source, want := range map[string]string{
		`@layers [core, ui, debug] @layer ui { fn page(n) = let _ = log(n) in text(n) } 1`:         "pure layer 'ui' cannot call 'log', which is only defined in impure layer 'debug' (ui is always pure",
		`@layers [core, ui, data] @layer ui { fn page() = text(data.get("a")) } 1`:                 "pure layer 'ui' cannot call 'data.get' from impure layer 'data' (ui is always pure",
		`@layers [core, ui, debug] @layer<impure> ui { fn page(n) = let _ = log(n) in text(n) } 1`: "the ui layer cannot be marked impure: ui is always pure",
		`@layers [core, debug] @layer core { fn f(n) = log(n) } 1`:                                 "(core is always pure: move the effect",
		`@layers [core, debug, a] @layer a { fn f(n) = log(n) } 1`:                                 "(mark the layer with @layer<impure>",
	} {
		if err := executeExpectError(t, source); !strings.Contains(err.Error(), want) {
			t.Errorf("%s:\n got %v\nwant %s", source, err, want)
		}
	}
	for _, source := range []string{
		`@layers [core, ui] @layer<pure> ui { fn page(n) = text(n) } 1`,
		`@layers [core, ui, debug] @layer ui { fn page(n) = text(n) } @layer debug { fn page(n) = let _ = log(n) in ui.page(n) } page(1)`,
	} {
		if _, _, err := run(t, source); err != nil {
			t.Errorf("%s: %v", source, err)
		}
	}
}
