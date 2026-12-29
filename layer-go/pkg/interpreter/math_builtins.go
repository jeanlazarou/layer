package interpreter

import (
	"fmt"
	"math"
	"sort"

	"github.com/jeanlazarou/layer/pkg/layers"
)

// defineMath adds the numbers-and-lists part of the core layer that drawing
// needs. All of it is pure: random is a hash of its seeds, so a picture is
// the same every time it is drawn.
func defineMath(lc *layers.LayerContext) {
	lc.Define("range", rangeOf)
	lc.Define("flatten", flatten)
	lc.Define("reverse", reverse)
	lc.Define("sort", sortList)
	lc.Define("nth", nth)
	lc.Define("random", random)

	lc.Define("sin", floatFunc("sin", math.Sin))
	lc.Define("cos", floatFunc("cos", math.Cos))
	lc.Define("sqrt", floatFunc("sqrt", math.Sqrt))
	lc.Define("floor", wholeFunc("floor", math.Floor))
	lc.Define("round", wholeFunc("round", math.Round))
	lc.Define("abs", func(args ...interface{}) (interface{}, error) {
		if _, err := numbers("abs", 1, args); err != nil {
			return nil, err
		}
		if n, ok := args[0].(int64); ok {
			if n < 0 {
				return negate(n), nil
			}
			return n, nil
		}
		return math.Abs(*toFloat64(args[0])), nil
	})
	lc.Define("min", pick("min", func(a, b interface{}) bool { return compare(a, "<=", b) }))
	lc.Define("max", pick("max", func(a, b interface{}) bool { return compare(a, ">=", b) }))
}

// numbers checks that args are n numbers.
func numbers(name string, n int, args []interface{}) ([]float64, error) {
	if len(args) != n {
		return nil, fmt.Errorf("%s expects %d argument%s, got %d", name, n, plural(n), len(args))
	}
	out := make([]float64, n)
	for k, arg := range args {
		f := toFloat64(arg)
		if f == nil {
			return nil, fmt.Errorf("%s needs a number, got %s", name, typeName(arg))
		}
		out[k] = *f
	}
	return out, nil
}

func floatFunc(name string, f func(float64) float64) func(...interface{}) (interface{}, error) {
	return func(args ...interface{}) (interface{}, error) {
		n, err := numbers(name, 1, args)
		if err != nil {
			return nil, err
		}
		return f(n[0]), nil
	}
}

// wholeFunc returns an integer when it fits in one.
func wholeFunc(name string, f func(float64) float64) func(...interface{}) (interface{}, error) {
	return func(args ...interface{}) (interface{}, error) {
		n, err := numbers(name, 1, args)
		if err != nil {
			return nil, err
		}
		if v := f(n[0]); math.Abs(v) < 1<<53 {
			return int64(v), nil
		} else {
			return v, nil
		}
	}
}

// pick returns the first argument when keep holds, else the second, as given
// (an integer stays an integer).
func pick(name string, keep func(a, b interface{}) bool) func(...interface{}) (interface{}, error) {
	return func(args ...interface{}) (interface{}, error) {
		if _, err := numbers(name, 2, args); err != nil {
			return nil, err
		}
		if keep(args[0], args[1]) {
			return args[0], nil
		}
		return args[1], nil
	}
}

// maxRange bounds range: a typo shouldn't exhaust the browser's memory.
const maxRange = 100_000

// rangeOf is range(n) = [0, ..., n - 1] and range(a, b) = [a, ..., b - 1].
func rangeOf(args ...interface{}) (interface{}, error) {
	bounds := make([]int64, len(args))
	for k, arg := range args {
		n, ok := arg.(int64)
		if !ok {
			return nil, fmt.Errorf("range needs whole numbers, got %s", ShowNested(arg))
		}
		bounds[k] = n
	}
	var from, to int64
	switch len(bounds) {
	case 1:
		to = bounds[0]
	case 2:
		from, to = bounds[0], bounds[1]
	default:
		return nil, fmt.Errorf("range expects range(n) or range(from, to), got %d arguments", len(args))
	}
	if to <= from {
		return []interface{}{}, nil
	}
	if size := uint64(to) - uint64(from); size > maxRange {
		return nil, fmt.Errorf("range of %d numbers is too long (the limit is %d)", size, maxRange)
	}
	out := make([]interface{}, 0, to-from)
	for n := from; n < to; n++ {
		out = append(out, n)
	}
	return out, nil
}

func listArg(name string, args []interface{}) ([]interface{}, error) {
	if len(args) != 1 {
		return nil, fmt.Errorf("%s expects 1 argument (list), got %d", name, len(args))
	}
	list, ok := args[0].([]interface{})
	if !ok {
		return nil, fmt.Errorf("%s needs a list, got %s", name, typeName(args[0]))
	}
	return list, nil
}

// flatten removes every level of nesting: [[a], [b, [c]]] → [a, b, c].
func flatten(args ...interface{}) (interface{}, error) {
	list, err := listArg("flatten", args)
	if err != nil {
		return nil, err
	}
	return appendFlat(make([]interface{}, 0, len(list)), list), nil
}

func appendFlat(out, list []interface{}) []interface{} {
	for _, item := range list {
		if nested, ok := item.([]interface{}); ok {
			out = appendFlat(out, nested)
		} else {
			out = append(out, item)
		}
	}
	return out
}

func reverse(args ...interface{}) (interface{}, error) {
	list, err := listArg("reverse", args)
	if err != nil {
		return nil, err
	}
	out := make([]interface{}, len(list))
	for k, item := range list {
		out[len(list)-1-k] = item
	}
	return out, nil
}

func sortList(args ...interface{}) (interface{}, error) {
	list, err := listArg("sort", args)
	if err != nil {
		return nil, err
	}
	allNumbers, allStrings := true, true
	for _, item := range list {
		_, isString := item.(string)
		allStrings = allStrings && isString
		allNumbers = allNumbers && toFloat64(item) != nil
	}
	if !allNumbers && !allStrings {
		return nil, fmt.Errorf("sort needs a list of numbers or a list of strings")
	}
	out := append([]interface{}{}, list...)
	sort.SliceStable(out, func(a, b int) bool {
		if allNumbers {
			return compare(out[a], "<", out[b])
		}
		return out[a].(string) < out[b].(string)
	})
	return out, nil
}

// nth is nth(list, index), counting from 0.
func nth(args ...interface{}) (interface{}, error) {
	if len(args) != 2 {
		return nil, fmt.Errorf("nth expects 2 arguments (list, index), got %d", len(args))
	}
	list, ok := args[0].([]interface{})
	if !ok {
		return nil, fmt.Errorf("nth needs a list, got %s", typeName(args[0]))
	}
	index, ok := args[1].(int64)
	if !ok {
		return nil, fmt.Errorf("nth needs a whole number as index, got %s", ShowNested(args[1]))
	}
	if index < 0 || index >= int64(len(list)) {
		return nil, fmt.Errorf("nth: index %d is outside a list of %d (the first is 0)", index, len(list))
	}
	return list[index], nil
}

// random(seed, ...) is a number from 0 up to 1 that only depends on its
// seeds: random(i) scatters, random(i, floor(t * 8)) flickers.
func random(args ...interface{}) (interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("random needs a seed — random(i) is always the same number for the same i; use random(i, floor(t)) for one that changes over time")
	}
	h := uint64(0x9e3779b97f4a7c15)
	for _, arg := range args {
		f := toFloat64(arg)
		if f == nil {
			return nil, fmt.Errorf("random needs numbers as seeds, got %s", typeName(arg))
		}
		// + 0 makes -0 and 0 the same seed. The rest is splitmix64's mixer.
		h = (h ^ math.Float64bits(*f+0)) + 0x9e3779b97f4a7c15
		h = (h ^ (h >> 30)) * 0xbf58476d1ce4e5b9
		h = (h ^ (h >> 27)) * 0x94d049bb133111eb
		h ^= h >> 31
	}
	return float64(h>>11) / (1 << 53), nil
}
