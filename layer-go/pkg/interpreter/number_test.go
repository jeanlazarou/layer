package interpreter

import (
	"fmt"
	"math"
	"strings"
	"testing"

	"github.com/jeanlazarou/layer/pkg/lexer"
	"github.com/jeanlazarou/layer/pkg/parser"
)

func evalNumber(t *testing.T, src string) (interface{}, error) {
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

// A result that doesn't fit an integer is a float, never a wrong integer.
func TestIntegerArithmeticOutOfRange(t *testing.T) {
	for src, want := range map[string]string{
		`1 / 0`:                  "+Inf",
		`1.0 / 0`:                "+Inf",
		`(0 - 1) / 0`:            "-Inf",
		`2 ^ 64 == 2.0 ^ 64`:     "true",
		`10 ^ 18 * 10 > 10 ^ 18`: "true",
		`2 ^ 62`:                 "4611686018427387904",
		`6 / 3`:                  "2",
		`7 / 2`:                  "3.5",
		`to_int(0 - 2.7)`:        "-2",
	} {
		v, err := evalNumber(t, src)
		if err != nil {
			t.Errorf("%s: %v", src, err)
		} else if got := ShowNested(v); got != want {
			t.Errorf("%s = %s, want %s", src, got, want)
		}
	}
	if _, err := evalNumber(t, `to_int(1 / 0)`); err == nil || !strings.Contains(err.Error(), "cannot convert +Inf to an integer") {
		t.Errorf("to_int(1 / 0): %v", err)
	}
}

// Arithmetic on two numbers skips the operators' functions (numberOp): both
// must agree on every result.
func TestNumberOpAgreesWithTheOperators(t *testing.T) {
	values := []interface{}{int64(0), int64(1), int64(-7), int64(3), int64(1) << 62, 0.0, 0.5, -2.25, 3.0, math.Inf(1)}
	interp := NewInterpreter()
	for _, op := range []string{"+", "-", "*", "/", "%", "<", ">", "<=", ">=", "==", "!=", "^"} {
		fn, err := interp.layerContext.Lookup(op)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range values {
			for _, b := range values {
				got, ok := numberOp(op, a, b)
				if !ok {
					continue // left to the operator's function
				}
				want, err := callValue(fn, a, b)
				if err != nil || fmt.Sprintf("%T %v", got, got) != fmt.Sprintf("%T %v", want, want) {
					t.Errorf("%v %s %v: %T %v, the operator gives %T %v (%v)", a, op, b, got, got, want, want, err)
				}
			}
		}
	}
	if _, ok := numberOp("+", "a", "b"); ok {
		t.Error("strings are not numbers")
	}
}

// and/or stop at the left side when it decides the result.
func TestLogicalOperatorsShortCircuit(t *testing.T) {
	for src, want := range map[string]string{
		`[true and true, true and false, false and true, false and false]`: "[true, false, false, false]",
		`[true or true, true or false, false or true, false or false]`:     "[true, true, true, false]",
		`let s = {shape: "line"} in s.shape == "circle" and s.size < 20`:   "false",
		`let s = {shape: "line"} in s.shape == "line" or s.size < 20`:      "true",
		`let xs = [] in length(xs) > 0 and head(xs) > 1 or true`:           "true",
	} {
		v, err := evalNumber(t, src)
		if err != nil {
			t.Errorf("%s: %v", src, err)
		} else if got := ShowNested(v); got != want {
			t.Errorf("%s = %s, want %s", src, got, want)
		}
	}
	for src, want := range map[string]string{
		`1 and true`:                             "operator and needs two booleans, got integer on its left",
		`"a" or true`:                            "operator or needs two booleans, got string on its left",
		`true and 1`:                             "operator and needs two booleans, got boolean and integer",
		`false or 1`:                             "operator or needs two booleans, got boolean and integer",
		`let s = {a: 1} in true and s.size < 20`: "size",
		`false and nope`:                         "undefined name 'nope'", // still checked before running
	} {
		if _, err := evalNumber(t, src); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: error %v, want %q", src, err, want)
		}
	}
}

// Closures share their scope; what is bound later must not leak into them.
func TestClosuresKeepTheirScope(t *testing.T) {
	for src, want := range map[string]string{
		`let x = 1 in let f = λ(y) -> x + y in let x = 10 in f(x)`:                                                "11",
		`let fs = map(λ(i) -> λ(x) -> x * i, [1, 2, 3]) in map(λ(f) -> f(10), fs)`:                                "[10, 20, 30]",
		`let x = 1 in [match {a: 5} with | {a: x} -> x, x]`:                                                       "[5, 1]",
		`match [1, [2, 3], 4] with | [a, [b, ...c], ...d] when a > 1 -> 0 | [a, [b, ...c], ...d] -> [a, b, c, d]`: "[1, 2, [3], [4]]",
	} {
		v, err := evalNumber(t, src)
		if err != nil {
			t.Errorf("%s: %v", src, err)
		} else if got := ShowNested(v); got != want {
			t.Errorf("%s = %s, want %s", src, got, want)
		}
	}
}

// How operators group, seen in the results.
func TestOperatorGrouping(t *testing.T) {
	for src, want := range map[string]string{
		`2 ^ 3 ^ 2`:                  "512", // 2 ^ (3 ^ 2)
		`(2 ^ 3) ^ 2`:                "64",
		`2 * 3 ^ 2`:                  "18",
		`2 ^ -1`:                     "0.5",
		`5 - 2 - 1`:                  "2",
		`not 1 == 2`:                 "true", // not (1 == 2)
		`-2 ^ 2`:                     "-4",
		`(-2) ^ 2`:                   "4",
		`2 ^ -1 * 4`:                 "2",
		`-2 * 3`:                     "-6",
		`1 - -2 ^ 2`:                 "5",
		`- -2`:                       "2",
		`not 1 + 1 > 3`:              "true",
		`not true and false`:         "false", // (not true) and false
		`not false or true`:          "true",
		`not not 1 == 1`:             "true",
		`true == not 1 == 2`:         "true",
		`false and not 1 == 2`:       "false",
		`not (true and false)`:       "true",
		`(not true) == false`:        "true",
		`not 2 ^ 2 ^ 3 == 256`:       "false",
		`if not 1 > 2 then 1 else 0`: "1",
	} {
		v, err := evalNumber(t, src)
		if err != nil {
			t.Errorf("%s: %v", src, err)
		} else if got := ShowNested(v); got != want {
			t.Errorf("%s = %s, want %s", src, got, want)
		}
	}
}
