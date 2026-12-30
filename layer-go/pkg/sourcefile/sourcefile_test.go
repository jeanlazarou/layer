package sourcefile

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSplitEnabledLayers(t *testing.T) {
	source := `@layers [core, debug, ui]

@layer core {
	fn test() = 42
}

test()
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	expected := []string{"core", "debug", "ui"}
	if len(file.EnabledLayers) != len(expected) {
		t.Fatalf("Expected %d layers, got %d", len(expected), len(file.EnabledLayers))
	}
	for i, layer := range expected {
		if file.EnabledLayers[i] != layer {
			t.Errorf("Expected layer %s at position %d, got %s", layer, i, file.EnabledLayers[i])
		}
	}
}

// Without @layers every declared layer runs, so none of them is hidden.
func TestSplitWithoutDirectiveEnablesDeclaredLayers(t *testing.T) {
	for source, want := range map[string]string{
		"@layer core { fn f(x) = x }\n@layer top { fn f(x) = core.f(x) * 10 }\nf(1)":    "core,top",
		"@layers [core]\n@layer core { fn f(x) = x }\n@layer top { fn f(x) = 1 }\nf(1)": "core",
		"@layers []\n@layer top { fn f(x) = 1 }\n1":                                     "",
		"1 + 1": "",
	} {
		file, err := Split(source)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(file.EnabledLayers, ","); got != want {
			t.Errorf("%s\nenabled layers %q, want %q", source, got, want)
		}
	}
}

func TestSplitJoinsTheBlocksOfALayer(t *testing.T) {
	file, err := Split("@layer a { fn f(x) = 1 }\n@layer b { fn h(x) = 3 }\n# more\n@layer a { fn g(x) = 2 }\nf(1) + g(1)")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := file.Layers["a"], "fn f(x) = 1\n\n# more\nfn g(x) = 2"; got != want {
		t.Errorf("layer a is %q, want %q", got, want)
	}
}

func TestSplitLayerCode(t *testing.T) {
	source := `@layers [core, debug]

@layer core {
	fn factorial(n) =
		match n with
		| 0 -> 1
		| n -> n * factorial(n - 1)
}

@layer debug {
	fn factorial(n) =
		let _ = log("Computing factorial of {n}") in
			core.factorial(n)
}

factorial(5)
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	coreCode, hasCoreCode := file.Layers["core"]
	if !hasCoreCode || len(coreCode) < 10 {
		t.Errorf("Expected substantial core layer code, got: %q", coreCode)
	}
	if !strings.Contains(coreCode, "fn factorial(n)") {
		t.Errorf("Core layer code missing function definition: %q", coreCode)
	}

	debugCode, hasDebugCode := file.Layers["debug"]
	if !hasDebugCode || debugCode == "" {
		t.Errorf("Expected debug layer code, got: %q", debugCode)
	}
}

func TestSplitMainExpression(t *testing.T) {
	source := `@layers [core]

@layer core {
	fn test() = 42
}

test() + 10
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	if file.MainExpression != "test() + 10" {
		t.Errorf("Expected 'test() + 10', got %q", file.MainExpression)
	}
}

func TestSplitBracesInStringsAndComments(t *testing.T) {
	source := `@layers [core]

@layer core {
	# a comment with a stray brace } should not close the block
	fn describe() = "a string with braces { } inside"
}

describe()
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	coreCode := file.Layers["core"]
	if !strings.Contains(coreCode, `"a string with braces { } inside"`) {
		t.Errorf("Layer body truncated by brace inside string/comment: %q", coreCode)
	}
	if file.MainExpression != "describe()" {
		t.Errorf("Expected 'describe()', got %q", file.MainExpression)
	}
}

func TestSplitNestedBraces(t *testing.T) {
	source := `@layers [core]

@layer core {
	fn person() = { name: "Layer", tags: { a: 1 } }
}

person()
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	if !strings.Contains(file.Layers["core"], `tags: { a: 1 }`) {
		t.Errorf("Nested record braces broke extraction: %q", file.Layers["core"])
	}
	if file.MainExpression != "person()" {
		t.Errorf("Expected 'person()', got %q", file.MainExpression)
	}
}

func TestSplitConditionalLayersAndBlendMode(t *testing.T) {
	source := `@layers [core, debug if env == "development"] blend: chain

@layer core {
	fn test() = 42
}

@layer debug {
	fn test() = core.test()
}

test()
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	expected := []string{"core", "debug"}
	if len(file.EnabledLayers) != len(expected) {
		t.Fatalf("Expected layers %v, got %v", expected, file.EnabledLayers)
	}
	for i, layer := range expected {
		if file.EnabledLayers[i] != layer {
			t.Errorf("Expected layer %s at position %d, got %s", layer, i, file.EnabledLayers[i])
		}
	}
	if file.MainExpression != "test()" {
		t.Errorf("Expected 'test()', got %q", file.MainExpression)
	}
}

func TestSplitNoLayerBlocks(t *testing.T) {
	source := `@layers [core] blend: override

1 + 2
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	if file.MainExpression != "1 + 2" {
		t.Errorf("Expected '1 + 2', got %q", file.MainExpression)
	}
}

func TestSplitUnicodeSource(t *testing.T) {
	source := `@layers [core]

@layer core {
	fn double(x) = λ(y) -> y * 2
}

double(1)
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}

	if !strings.Contains(file.Layers["core"], "λ(y) -> y * 2") {
		t.Errorf("Unicode lambda broke position slicing: %q", file.Layers["core"])
	}
}

func TestSplitInvalidSourceReturnsError(t *testing.T) {
	if _, err := Split("@layer core {"); err == nil {
		t.Error("Expected an error for unterminated layer block")
	}
}

func TestDedent(t *testing.T) {
	code := `    fn factorial(n) =
        match n with
        | 0 -> 1
        | n -> n * factorial(n - 1)`

	expected := `fn factorial(n) =
    match n with
    | 0 -> 1
    | n -> n * factorial(n - 1)`

	if got := dedent(code); got != expected {
		t.Errorf("Dedent failed.\nExpected:\n%s\nGot:\n%s", expected, got)
	}
}

func TestSplitPurityBlendAndInactiveLayers(t *testing.T) {
	file, err := Split(`@layers [core, cache] blend: fallback

@layer<impure> cache {
    fn fetch(k) = k
}

@layer<pure> core {
    fn id2(x) = x
}

@layer hidden {
    fn h() = 1
}

fetch("a")`)
	if err != nil {
		t.Fatal(err)
	}
	if file.BlendMode != "fallback" {
		t.Errorf("blend mode %q", file.BlendMode)
	}
	if file.Layers["cache"] != "fn fetch(k) = k" {
		t.Errorf("impure layer body not extracted: %q", file.Layers["cache"])
	}
	if file.Purity["cache"] != "impure" || file.Purity["core"] != "pure" {
		t.Errorf("purity %v", file.Purity)
	}
	if strings.Join(file.DeclaredLayers, ",") != "cache,core,hidden" {
		t.Errorf("declared layers %v", file.DeclaredLayers)
	}
	if strings.Join(file.EnabledLayers, ",") != "core,cache" {
		t.Errorf("enabled layers %v", file.EnabledLayers)
	}
	if file.MainExpression != `fetch("a")` {
		t.Errorf("main %q", file.MainExpression)
	}
}

func TestSplitBlendMap(t *testing.T) {
	file, err := Split(`@layers [core, cache] blend: {_: chain, fetch: fallback}
@layer core {
    fn fetch(k) = k
}
fetch(1)`)
	if err != nil {
		t.Fatal(err)
	}
	if file.BlendMode != "chain" || file.BlendModes["fetch"] != "fallback" || len(file.BlendModes) != 1 {
		t.Errorf("blend %q %v", file.BlendMode, file.BlendModes)
	}
	if file.MainExpression != "fetch(1)" {
		t.Errorf("main %q", file.MainExpression)
	}

	// No @layer blocks: the blend map must not leak into the main expression.
	file, err = Split("@layers [core] blend: {_: collect}\n1 + 1")
	if err != nil {
		t.Fatal(err)
	}
	if file.MainExpression != "1 + 1" {
		t.Errorf("main %q", file.MainExpression)
	}
}

func TestSplitKeepsConditions(t *testing.T) {
	source := `@layers [core,
    debug if env == "dev",   # a comment
    perf if level > 2 and
        contains([1, 2], level),
    ui] blend: chain

@layer core { fn f() = 1 }

f()
`
	file, err := Split(source)
	if err != nil {
		t.Fatalf("Split failed: %v", err)
	}
	want := map[string]string{"debug": `env == "dev"`, "perf": `level > 2 and contains([1, 2], level)`}
	if len(file.Conditions) != len(want) {
		t.Fatalf("conditions %v, want %v", file.Conditions, want)
	}
	for name, text := range want {
		if file.Conditions[name] != text {
			t.Errorf("%s: condition %q, want %q", name, file.Conditions[name], text)
		}
	}
	if strings.Join(file.EnabledLayers, ",") != "core,debug,perf,ui" {
		t.Errorf("enabled layers %v", file.EnabledLayers)
	}
}

func TestSplitKeepsComments(t *testing.T) {
	file, err := Split(`# Title
#   aligned:  text

# About
@layers [core, # the base
         fx] # both
# On core

# { more
@layer core { # inside
    fn f() = 1
} # end of core
# On fx
@layer<impure> fx { fn f() = 2 }
# On main
f()
# Result: 2`)
	if err != nil {
		t.Fatal(err)
	}
	for what, c := range map[string][2]string{
		"header": {file.Header, "# Title\n#   aligned:  text\n\n# About\n# the base\n# both"},
		"core":   {file.Layers["core"], "# On core\n\n# { more\n\n# inside\nfn f() = 1\n# end of core"},
		"fx":     {file.Layers["fx"], "# On fx\nfn f() = 2"},
		"main":   {file.MainExpression, "# On main\nf()\n# Result: 2"},
	} {
		if c[0] != c[1] {
			t.Errorf("%s:\n%s\nwant:\n%s", what, c[0], c[1])
		}
	}
}

func TestSplitHeaderWithoutDirective(t *testing.T) {
	file, err := Split("# Title\n\n# On core\n@layer core { fn f() = 1 }\nf()")
	if err != nil {
		t.Fatal(err)
	}
	if file.Header != "# Title" || file.Layers["core"] != "# On core\nfn f() = 1" {
		t.Errorf("header %q, core %q", file.Header, file.Layers["core"])
	}
	// Without layers, everything is the main expression.
	file, err = Split("# Title\n1 + 1")
	if err != nil || file.Header != "" || file.MainExpression != "# Title\n1 + 1" {
		t.Errorf("header %q, main %q (%v)", file.Header, file.MainExpression, err)
	}
}

// Every comment of every example is in exactly one part.
func TestSplitLosesNoCommentOfTheExamples(t *testing.T) {
	files, err := filepath.Glob("../../../examples/*.layer")
	if err != nil || len(files) == 0 {
		t.Fatalf("no examples: %v", err)
	}
	for _, path := range files {
		src, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		file, err := Split(string(src))
		if err != nil {
			t.Fatal(err)
		}
		parts := []string{file.Header, file.MainExpression}
		for _, code := range file.Layers {
			parts = append(parts, code)
		}
		all := strings.Join(parts, "\n")
		if got, want := strings.Count(all, "#"), strings.Count(string(src), "#"); got != want {
			t.Errorf("%s: %d # signs after splitting, %d before", filepath.Base(path), got, want)
		}
	}
}
