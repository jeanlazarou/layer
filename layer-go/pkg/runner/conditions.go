package runner

import (
	"fmt"

	"github.com/jeanlazarou/layer/pkg/ast"
	"github.com/jeanlazarou/layer/pkg/interpreter"
)

// Variable is a variable read by @layers conditions, with the value the
// conditions saw.
type Variable struct {
	interpreter.ConditionVar
	// Value is the given value (Options.Vars) or, with DefaultVars, the
	// default; nil when neither.
	Value interface{} `json:"value"`
	// Default is true when no value was given.
	Default bool `json:"default"`
	// Integer: the variable takes whole numbers. The numbers the conditions
	// compare it with are all integers (or, compared with none, its value is
	// one).
	Integer bool `json:"integer"`
}

// seedVars sets opts.Vars in interp and, with DefaultVars, the default of
// every condition variable that has no value. It returns the condition
// variables with their values.
func seedVars(interp *interpreter.Interpreter, program *ast.Program, opts Options) []Variable {
	for k, v := range opts.Vars {
		interp.SetVar(k, v)
	}
	vars := []Variable{}
	for _, cv := range interp.ConditionVars(program) {
		value, given := opts.Vars[cv.Name]
		if !given && opts.DefaultVars {
			value = cv.Default()
			interp.SetVar(cv.Name, value)
		}
		vars = append(vars, Variable{ConditionVar: cv, Value: value, Default: !given, Integer: wholeNumbers(cv, value)})
	}
	return vars
}

func wholeNumbers(cv interpreter.ConditionVar, value interface{}) bool {
	numbers := 0
	for _, v := range cv.Values {
		switch v.(type) {
		case int64:
			numbers++
		case float64:
			return false
		}
	}
	if numbers > 0 {
		return true
	}
	_, ok := value.(int64)
	return ok
}

// GridAxis is one axis of ConditionGrid: a variable and the values it takes
// along the axis.
type GridAxis struct {
	Name   string        `json:"name"`
	Values []interface{} `json:"values"`
}

// GridResult is the outcome of ConditionGrid.
type GridResult struct {
	Success bool `json:"success"`
	// Layers are the layers listed in @layers with a condition, in order.
	Layers []string `json:"layers"`
	// Cells[row][col] tells which of Layers are on with the Y variable at
	// Y.Values[row] and the X variable at X.Values[col]: bit k is set when
	// Layers[k] is. A cell is -1 where a condition fails.
	Cells  [][]int `json:"cells"`
	Errors []Issue `json:"errors"`
}

// ConditionGrid evaluates the @layers conditions of source at every point of
// a grid over two variables, the other variables set as in a run (Vars,
// DefaultVars). It runs no layer code: the editor's condition pad paints
// which layers each point turns on.
func ConditionGrid(source string, opts Options, x, y GridAxis) (res GridResult) {
	res = GridResult{Layers: []string{}, Cells: [][]int{}, Errors: []Issue{}}
	defer func() {
		if r := recover(); r != nil {
			res.Success = false
			res.Errors = append(res.Errors, Issue{Kind: "internal", Message: fmt.Sprintf("interpreter panic: %v", r)})
		}
	}()

	program, issues := Parse(source)
	if issues != nil {
		res.Errors = issues
		return res
	}
	interp := interpreter.NewInterpreter()
	interp.LogSink = nil
	seedVars(interp, program, opts)
	for _, s := range interp.ConditionStates(program) {
		res.Layers = append(res.Layers, s.Layer)
	}

	for _, yv := range y.Values {
		row := make([]int, len(x.Values))
		interp.SetVar(y.Name, yv)
		for col, xv := range x.Values {
			interp.SetVar(x.Name, xv)
			for k, s := range interp.ConditionStates(program) {
				if s.Error != "" {
					row[col] = -1
					break
				}
				if s.Active {
					row[col] |= 1 << k
				}
			}
		}
		res.Cells = append(res.Cells, row)
	}
	res.Success = true
	return res
}
