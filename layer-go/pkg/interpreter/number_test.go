package interpreter

import (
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
