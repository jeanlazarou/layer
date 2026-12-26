package interpreter

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/lexer"
	"github.com/jeanlazarou/layer/pkg/parser"
)

func evalSource(t *testing.T, src string) (interface{}, error) {
	t.Helper()
	tokens, err := lexer.Tokenize(src)
	if err != nil {
		t.Fatal(err)
	}
	program, err := parser.Parse(tokens)
	if err != nil {
		t.Fatal(err)
	}
	return NewInterpreter().Execute(program)
}

func TestMathBuiltins(t *testing.T) {
	for src, want := range map[string]string{
		`range(3)`:                          "[0, 1, 2]",
		`range(2, 5)`:                       "[2, 3, 4]",
		`range(3, 1)`:                       "[]",
		`flatten([1, [2, [3]], []])`:        "[1, 2, 3]",
		`reverse([1, 2, 3])`:                "[3, 2, 1]",
		`sort([3, 1.5, 2])`:                 "[1.5, 2, 3]",
		`sort(["b", "a"])`:                  `["a", "b"]`,
		`nth(["a", "b"], 1)`:                `"b"`,
		`[floor(2.7), floor(-2.1)]`:         "[2, -3]",
		`[round(2.5), abs(-3), abs(-1.5)]`:  "[3, 3, 1.5]",
		`[min(1, 2), max(1, 2), max(1, 2)]`: "[1, 2, 2]",
		`[sin(0) == 0, cos(0) == 1]`:        "[true, true]",
		`sqrt(9) == 3`:                      "true",
		`random(4, 2) == random(4, 2)`:      "true",
		`random(4, 2) == random(2, 4)`:      "false",
		// Every value is in [0, 1), and they are spread out.
		`length(filter(λ(i) -> random(i) >= 0 and random(i) < 1, range(1000)))`: "1000",
	} {
		v, err := evalSource(t, src)
		if err != nil {
			t.Errorf("%s: %v", src, err)
		} else if got := ShowNested(v); got != want {
			t.Errorf("%s = %s, want %s", src, got, want)
		}
	}
	v, err := evalSource(t, `length(filter(λ(i) -> random(i) < 0.5, range(1000)))`)
	if n, _ := v.(int64); err != nil || n < 430 || n > 570 {
		t.Errorf("random is not evenly spread: %v of 1000 below 0.5 (%v)", v, err)
	}
}

func TestMathBuiltinErrors(t *testing.T) {
	for src, want := range map[string]string{
		`range(1.5)`:       "whole numbers",
		`range(100000000)`: "too long",
		`range(0 - 9000000000000000000, 9000000000000000000)`: "too long",
		`nth([1], 1)`:    "outside a list of 1",
		`sin("a")`:       "sin needs a number",
		`random()`:       "needs a seed",
		`sort([1, "a"])`: "list of numbers or a list of strings",
	} {
		if _, err := evalSource(t, src); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: error %v, want %q", src, err, want)
		}
	}
}

func TestSceneFillsInFieldsAndFlattensShapes(t *testing.T) {
	v, err := evalSource(t, `@layers [core, ui, fx]
@layer fx { fn mirror(s) = {s | x: 0 - s.x, glow: 5} }
scene({width: 100, shapes: [[mirror(circle({x: 3}))], label({text: 7})]})`)
	if err != nil {
		t.Fatal(err)
	}
	data, summary, ok := SceneData(v)
	if !ok || summary != "<scene: 2 shapes>" {
		t.Fatalf("summary %q, scene %v", summary, ok)
	}
	var got struct {
		Width, Height float64
		Shapes        []map[string]interface{}
	}
	if err := json.Unmarshal([]byte(data), &got); err != nil {
		t.Fatal(err)
	}
	if got.Width != 100 || got.Height != 450 || got.Shapes[0]["x"] != -3.0 || got.Shapes[0]["glow"] != 5.0 || got.Shapes[1]["text"] != "7" {
		t.Errorf("scene data: %s", data)
	}
}

func TestSceneErrors(t *testing.T) {
	for src, want := range map[string]string{
		`circle({radius: 3})`:  "unknown field 'radius'",
		`circle({x: "a"})`:     "x must be a number, got string",
		`scene({})`:            "shapes is missing",
		`scene({shapes: [1]})`: "shapes[0] is 1, not a shape",
		`scene({shapes: [{shape: "circle", x: 1}]})`:                "fills in every field",
		`scene({shapes: [{shape: "blob"}]})`:                        "is not a shape",
		`let c = circle({}) in scene({shapes: [{c | x: "far"}]})`:   "shapes[0]: x must be a number",
		`let c = circle({}) in scene({shapes: [{c | x: 1.0 / 0}]})`: "shapes[0].x",
		`scene({shapes: [], background: {color: 1}})`:               "unknown background field 'color'",
	} {
		if _, err := evalSource(t, "@layers [core, ui]\n"+src); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: error %v, want %q", src, err, want)
		}
	}
}
