package parser

import (
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/ast"
	"github.com/jeanlazarou/layer/pkg/lexer"
)

func TestParseNumber(t *testing.T) {
	tokens, _ := lexer.Tokenize("42")
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if program.MainExpression == nil {
		t.Fatal("Expected main expression")
	}

	numLit, ok := program.MainExpression.(*ast.NumberLiteral)
	if !ok {
		t.Fatalf("Expected NumberLiteral, got %T", program.MainExpression)
	}

	if numLit.Value != int64(42) {
		t.Errorf("Expected value 42, got %v", numLit.Value)
	}
}

func TestParseBinaryOp(t *testing.T) {
	tokens, _ := lexer.Tokenize("2 + 3")
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	binOp, ok := program.MainExpression.(*ast.BinaryOp)
	if !ok {
		t.Fatalf("Expected BinaryOp, got %T", program.MainExpression)
	}

	if binOp.Operator != "+" {
		t.Errorf("Expected operator +, got %s", binOp.Operator)
	}
}

func TestParseFunctionDef(t *testing.T) {
	source := `
	@layers [core]

	@layer core {
		fn add(x, y) = x + y
	}
	`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	if len(program.LayerDeclarations) != 1 {
		t.Fatalf("Expected 1 layer declaration, got %d", len(program.LayerDeclarations))
	}

	layerDecl := program.LayerDeclarations[0]
	if layerDecl.LayerName != "core" {
		t.Errorf("Expected layer name 'core', got '%s'", layerDecl.LayerName)
	}

	if len(layerDecl.Definitions) != 1 {
		t.Fatalf("Expected 1 definition, got %d", len(layerDecl.Definitions))
	}

	funcDef, ok := layerDecl.Definitions[0].(*ast.FunctionDef)
	if !ok {
		t.Fatalf("Expected FunctionDef, got %T", layerDecl.Definitions[0])
	}

	if funcDef.Name != "add" {
		t.Errorf("Expected function name 'add', got '%s'", funcDef.Name)
	}

	if len(funcDef.Params) != 2 {
		t.Errorf("Expected 2 parameters, got %d", len(funcDef.Params))
	}
}

func TestParseMatch(t *testing.T) {
	source := `
	match n with
	| 0 -> 1
	| n -> n * 2
	`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	matchExpr, ok := program.MainExpression.(*ast.Match)
	if !ok {
		t.Fatalf("Expected Match, got %T", program.MainExpression)
	}

	if len(matchExpr.Cases) != 2 {
		t.Errorf("Expected 2 cases, got %d", len(matchExpr.Cases))
	}
}

func TestParseLetBinding(t *testing.T) {
	source := `let x = 42 in x + 1`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	letBinding, ok := program.MainExpression.(*ast.LetBinding)
	if !ok {
		t.Fatalf("Expected LetBinding, got %T", program.MainExpression)
	}

	if letBinding.Name != "x" {
		t.Errorf("Expected name 'x', got '%s'", letBinding.Name)
	}
}

func TestParseFunctionCall(t *testing.T) {
	source := `factorial(5)`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	funcCall, ok := program.MainExpression.(*ast.FunctionCall)
	if !ok {
		t.Fatalf("Expected FunctionCall, got %T", program.MainExpression)
	}

	ident, ok := funcCall.Function.(*ast.Identifier)
	if !ok {
		t.Fatalf("Expected Identifier for function, got %T", funcCall.Function)
	}

	if ident.Name != "factorial" {
		t.Errorf("Expected function name 'factorial', got '%s'", ident.Name)
	}

	if len(funcCall.Arguments) != 1 {
		t.Errorf("Expected 1 argument, got %d", len(funcCall.Arguments))
	}
}

func TestParseLambda(t *testing.T) {
	source := `λ(x, y) -> x + y`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	lambda, ok := program.MainExpression.(*ast.Lambda)
	if !ok {
		t.Fatalf("Expected Lambda, got %T", program.MainExpression)
	}

	if len(lambda.Params) != 2 {
		t.Errorf("Expected 2 parameters, got %d", len(lambda.Params))
	}
}

func TestParseListLiteral(t *testing.T) {
	source := `[1, 2, 3, 4]`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	list, ok := program.MainExpression.(*ast.ListLiteral)
	if !ok {
		t.Fatalf("Expected ListLiteral, got %T", program.MainExpression)
	}

	if len(list.Elements) != 4 {
		t.Errorf("Expected 4 elements, got %d", len(list.Elements))
	}
}

func TestParseRecordLiteral(t *testing.T) {
	source := `{name: "Layer", version: 1}`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	record, ok := program.MainExpression.(*ast.RecordLiteral)
	if !ok {
		t.Fatalf("Expected RecordLiteral, got %T", program.MainExpression)
	}

	if len(record.Fields) != 2 || record.Fields[0].Name != "name" || record.Fields[1].Name != "version" {
		t.Errorf("Expected the fields name and version, got %v", record.Fields)
	}
}

func TestParameterGivenTwice(t *testing.T) {
	for source, want := range map[string]string{
		"λ(x, x) -> x":                        "1:6: the parameter 'x' is given twice",
		"@layer core { fn f(a, b, a) = a } 1": "1:26: the parameter 'a' is given twice",
	} {
		tokens, _ := lexer.Tokenize(source)
		if _, err := Parse(tokens); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want %s", source, err, want)
		}
	}
	for _, source := range []string{"λ(_, _) -> 0", "λ(x) -> λ(x) -> x", "f(?, ?)"} {
		tokens, _ := lexer.Tokenize(source)
		if _, err := Parse(tokens); err != nil {
			t.Errorf("%s: %v", source, err)
		}
	}
}

func TestPatternErrors(t *testing.T) {
	for source, want := range map[string]string{
		"match 1 with | [a, a] -> a":                 "1:20: the name 'a' is used twice in the pattern",
		"match 1 with | [a, ...a] -> a":              "1:23: the name 'a' is used twice in the pattern",
		"match 1 with | {x: a, y: [1, {z: a}]} -> a": "1:34: the name 'a' is used twice in the pattern",
		"match 1 with | {x: 1, x: 2} -> 0":           "1:23: field 'x' is given twice",
	} {
		tokens, _ := lexer.Tokenize(source)
		if _, err := Parse(tokens); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want %s", source, err, want)
		}
	}
	for _, source := range []string{
		"match 1 with | [_, _, ..._] -> 0",
		"match 1 with | [a] -> a | {x: a} -> a",
		"match 1 with | [a] -> match a with | [a] -> a",
	} {
		tokens, _ := lexer.Tokenize(source)
		if _, err := Parse(tokens); err != nil {
			t.Errorf("%s: %v", source, err)
		}
	}
}

func TestParseMemberAccess(t *testing.T) {
	source := `core.factorial`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	memberAccess, ok := program.MainExpression.(*ast.MemberAccess)
	if !ok {
		t.Fatalf("Expected MemberAccess, got %T", program.MainExpression)
	}

	if memberAccess.Member != "factorial" {
		t.Errorf("Expected member 'factorial', got '%s'", memberAccess.Member)
	}
}

func TestParseCompleteProgram(t *testing.T) {
	source := `
	@layers [core, debug]

	@layer core {
		fn factorial(n) =
			match n with
			| 0 -> 1
			| n -> n * factorial(n - 1)
	}

	@layer debug {
		fn factorial(n) =
			let _ = log("Computing fib({n})") in
				core.factorial(n)
	}

	factorial(5)
	`

	tokens, _ := lexer.Tokenize(source)
	program, err := Parse(tokens)

	if err != nil {
		t.Fatalf("Parse failed: %v", err)
	}

	// Check layers directive
	if program.LayersDirective == nil {
		t.Fatal("Expected layers directive")
	}

	if len(program.LayersDirective.Layers) != 2 {
		t.Errorf("Expected 2 layers, got %d", len(program.LayersDirective.Layers))
	}

	// Check layer declarations
	if len(program.LayerDeclarations) != 2 {
		t.Errorf("Expected 2 layer declarations, got %d", len(program.LayerDeclarations))
	}

	// Check main expression
	if program.MainExpression == nil {
		t.Fatal("Expected main expression")
	}

	_, ok := program.MainExpression.(*ast.FunctionCall)
	if !ok {
		t.Fatalf("Expected FunctionCall for main expression, got %T", program.MainExpression)
	}
}

func TestParseBlendMap(t *testing.T) {
	tokens, _ := lexer.Tokenize("@layers [core, a] blend: {_: chain, fetch: fallback, notify: collect}\n1")
	program, err := Parse(tokens)
	if err != nil {
		t.Fatal(err)
	}
	d := program.LayersDirective
	if d.BlendMode != "chain" {
		t.Errorf("default mode %q", d.BlendMode)
	}
	if len(d.BlendEntries) != 2 || d.BlendEntries[0].Name != "fetch" || d.BlendEntries[0].Mode != "fallback" ||
		d.BlendEntries[1].Name != "notify" || d.BlendEntries[1].Mode != "collect" {
		t.Errorf("entries %+v", d.BlendEntries)
	}
}

func TestParseBlendMapErrors(t *testing.T) {
	cases := map[string]string{
		"@layers [core] blend: {f: sideways}":          "unknown blend mode 'sideways'",
		"@layers [core] blend: {f: chain, f: collect}": "blend mode for 'f' is given twice",
		"@layers [core] blend: {f: chain g: collect}":  "expected ',' or '}' in blend map",
		"@layers [core] blend: {f chain}":              "expected COLON",
	}
	for src, want := range cases {
		tokens, _ := lexer.Tokenize(src)
		_, err := Parse(tokens)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: got %v, want error containing %q", src, err, want)
		}
	}
}

func TestParseCommas(t *testing.T) {
	// A missing comma is an error everywhere, a trailing one is not.
	for src, want := range map[string]string{
		"f(1 2)":              "1:5: expected ',' or ')', got NUMBER",
		"f(?, 1 2)":           "expected ',' or ')'",
		"[1 2]":               "expected ',' or ']'",
		"{a: 1 b: 2}":         "expected ',' or '}'",
		"{r | a: 1 b: 2}":     "expected ',' or '}'",
		"λ(x y) -> x":         "expected ',' or ')'",
		"@layers [core ui] 1": "expected ',' or ']'",
		"@layers [core] @layer core { fn f(x y) = x } 1": "expected ',' or ')'",
		"match v with | [a b] -> a":                      "expected ',' or ']'",
		"match v with | {a: x b: y} -> x":                "expected ',' or '}'",
	} {
		tokens, _ := lexer.Tokenize(src)
		if _, err := Parse(tokens); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: got %v, want error containing %q", src, err, want)
		}
	}
	for _, src := range []string{
		"f(1, 2,)", "f()", "[1, 2,]", "[]", "{a: 1,}", "{}", "λ(x,) -> x", "@layers [core, ui,] 1",
		"match v with | [a, ...rest] -> a | {a: x,} -> x",
	} {
		tokens, _ := lexer.Tokenize(src)
		if _, err := Parse(tokens); err != nil {
			t.Errorf("%q: %v", src, err)
		}
	}
}

func TestMatchNeedsACase(t *testing.T) {
	for src, want := range map[string]string{
		"match x with": "1:13: expected '|' and a first case after 'with', got EOF",
		"@layers [core] @layer core { fn f(x) = match x with } 1": "1:53: expected '|' and a first case after 'with', got RBRACE",
		"(match x with)":      "1:14: expected '|'",
		"match x with 1 -> 2": "1:14: expected '|'",
	} {
		tokens, _ := lexer.Tokenize(src)
		if _, err := Parse(tokens); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: got %v, want error containing %q", src, err, want)
		}
	}
}

func TestUIAnnotationIsExplained(t *testing.T) {
	tokens, _ := lexer.Tokenize("@layers [core, ui] @layer<ui> ui { fn p() = text(1) } p()")
	if _, err := Parse(tokens); err == nil || !strings.Contains(err.Error(), "@layer<ui> was removed") {
		t.Errorf("got %v", err)
	}
}
