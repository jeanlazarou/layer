package interpreter

import (
	"fmt"
	"math"
)

// numberOp applies an operator to two numbers, without looking up its
// function: programs that draw spend much of their time here. It is not ok
// for anything else (other operands, other operators), which the operator's
// function then handles, errors included. Only core can define an operator,
// so there is no layer to miss.
func numberOp(operator string, left, right interface{}) (result interface{}, ok bool) {
	var a, b float64
	switch x := left.(type) {
	case int64:
		if y, both := right.(int64); both {
			return integerOp(operator, x, y)
		}
		a = float64(x)
	case float64:
		a = x
	default:
		return nil, false
	}
	switch y := right.(type) {
	case int64:
		b = float64(y)
	case float64:
		b = y
	default:
		return nil, false
	}
	return floatOp(operator, a, b)
}

func floatOp(operator string, a, b float64) (result interface{}, ok bool) {
	switch operator {
	case "+":
		return a + b, true
	case "-":
		return a - b, true
	case "*":
		return a * b, true
	case "/":
		return a / b, true
	case "%":
		return math.Mod(a, b), true
	case "^":
		return math.Pow(a, b), true
	case "<":
		return a < b, true
	case ">":
		return a > b, true
	case "<=":
		return a <= b, true
	case ">=":
		return a >= b, true
	}
	return nil, false
}

// integerOp computes with integers, not through floats, which are only exact
// up to 2^53. The result is a float when no integer of 64 bits is right: a
// division with a remainder, a division by zero, a result that is too large.
func integerOp(operator string, a, b int64) (result interface{}, ok bool) {
	switch operator {
	case "+":
		if n := a + b; (n > a) == (b > 0) {
			return n, true
		}
	case "-":
		if n := a - b; (n < a) == (b > 0) {
			return n, true
		}
	case "*":
		if n, fits := multiply(a, b); fits {
			return n, true
		}
	case "/":
		if b != 0 && a%b == 0 && !(a == math.MinInt64 && b == -1) {
			return a / b, true
		}
	case "%":
		if b != 0 {
			return a % b, true
		}
	case "^":
		if n, fits := power(a, b); fits {
			return n, true
		}
	case "<":
		return a < b, true
	case ">":
		return a > b, true
	case "<=":
		return a <= b, true
	case ">=":
		return a >= b, true
	}
	return floatOp(operator, float64(a), float64(b))
}

func multiply(a, b int64) (n int64, fits bool) {
	if a == 0 || b == 0 {
		return 0, true
	}
	n = a * b
	// The first test: MinInt64 / -1 is MinInt64 again.
	if (n < 0) != ((a < 0) != (b < 0)) || n/b != a {
		return 0, false
	}
	return n, true
}

func power(a, b int64) (n int64, fits bool) {
	switch {
	case a == 1 || b == 0:
		return 1, true
	case a == -1:
		return 1 - 2*(b&1), true
	case b < 0:
		return 0, false
	}
	// By squares: a^13 is a * a^4 * a^8.
	for n = 1; ; b /= 2 {
		if b%2 == 1 {
			if n, fits = multiply(n, a); !fits {
				return 0, false
			}
		}
		if b <= 1 {
			return n, true
		}
		if a, fits = multiply(a, a); !fits {
			return 0, false
		}
	}
}

// operatorFunc is the function of an operator on numbers.
func operatorFunc(name string) func(...interface{}) (interface{}, error) {
	return func(args ...interface{}) (interface{}, error) {
		if len(args) != 2 {
			return nil, fmt.Errorf("expected 2 arguments, got %d", len(args))
		}
		if result, ok := numberOp(name, integer(args[0]), integer(args[1])); ok {
			return result, nil
		}
		return nil, fmt.Errorf("operator %s needs two numbers, got %s and %s", name, typeName(args[0]), typeName(args[1]))
	}
}

// integer accepts an int given by a host (SetVar).
func integer(val interface{}) interface{} {
	if n, ok := val.(int); ok {
		return int64(n)
	}
	return val
}

// negate is -val: a float for the one integer whose opposite doesn't fit.
func negate(val int64) interface{} {
	if val == math.MinInt64 {
		return -float64(val)
	}
	return -val
}

// compare applies a comparison operator to two numbers, integers exactly.
func compare(a interface{}, operator string, b interface{}) bool {
	result, _ := numberOp(operator, a, b)
	holds, _ := result.(bool)
	return holds
}

// equals is the equality of Layer: of ==, of patterns and of assert_equal.
// Lists and records are equal when what they hold is; functions, when they
// are the same one. Two integers are compared exactly. With a float, a tiny
// difference is accepted: 0.1 + 0.2 == 0.3.
func equals(a, b interface{}) bool {
	switch a := a.(type) {
	case []interface{}:
		b, ok := b.([]interface{})
		if !ok || len(a) != len(b) {
			return false
		}
		for k := range a {
			if !equals(a[k], b[k]) {
				return false
			}
		}
		return true
	case map[string]interface{}:
		b, ok := b.(map[string]interface{})
		if !ok || len(a) != len(b) {
			return false
		}
		for key, value := range a {
			if other, exists := b[key]; !exists || !equals(value, other) {
				return false
			}
		}
		return true
	case int64:
		if b, ok := b.(int64); ok {
			return a == b
		}
	case func(...interface{}) (interface{}, error):
		return false // Go can't compare them
	}
	x, y := toFloat64Safe(a), toFloat64Safe(b)
	if x != nil && y != nil {
		// The first test is for infinity: Inf - Inf is not a number.
		return *x == *y || math.Abs(*x-*y) < 1e-9
	}
	switch b.(type) {
	case []interface{}, map[string]interface{}, func(...interface{}) (interface{}, error):
		return false
	}
	return a == b
}
