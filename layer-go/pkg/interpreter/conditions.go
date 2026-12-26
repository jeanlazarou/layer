package interpreter

import (
	"errors"
	"fmt"

	"github.com/jeanlazarou/layer/pkg/ast"
)

// The conditions of @layers (`debug if env == "dev"`) read variables: on the
// command line they come from -D, in the editor from its condition
// variables. The functions below tell the editor which variables those are,
// what values the conditions compare them with, and which layers they turn
// on.

// ConditionVar is a variable read by the conditions of @layers.
type ConditionVar struct {
	Name string `json:"name"`
	// Values are the literals the conditions compare it with (env == "dev",
	// level > 2), in source order, without repeats.
	Values []interface{} `json:"values"`
	// Layers are the layers whose conditions read it.
	Layers []string `json:"layers"`
	// numeric: a condition calculates with it (t % 8 > 6).
	numeric bool
}

// Default is the value a variable starts at when none is given: the first
// value a condition compares it with, 0 if one calculates with it
// (`glitch if t % 8 > 6`), or true (`payments if beta`).
func (v ConditionVar) Default() interface{} {
	if len(v.Values) > 0 {
		return v.Values[0]
	}
	if v.numeric {
		return int64(0)
	}
	return true
}

// ConditionVars lists the variables the @layers conditions of program read,
// in order of first use. A variable is a name that no built-in defines:
// conditions are evaluated before the program's own layers load.
func (i *Interpreter) ConditionVars(program *ast.Program) []ConditionVar {
	if program.LayersDirective == nil {
		return nil
	}
	var vars []ConditionVar
	index := map[string]int{}
	lc := i.layerContext
	for _, entry := range program.LayersDirective.Layers {
		if entry.Condition == nil {
			continue
		}
		c := &checker{interp: i, seen: map[string]bool{}, knownLayers: map[string]bool{}}
		c.onRef = func(_ ast.Node, qualifier, name string, call bool) {
			if qualifier != "" || call || len(lc.LayersDefining(name)) > 0 {
				return
			}
			k, ok := index[name]
			if !ok {
				k = len(vars)
				index[name] = k
				vars = append(vars, ConditionVar{Name: name, Values: []interface{}{}, Layers: []string{}})
			}
			if !containsString(vars[k].Layers, entry.Name) {
				vars[k].Layers = append(vars[k].Layers, entry.Name)
			}
		}
		c.walk(entry.Condition, nil)
		comparedLiterals(entry.Condition, func(name string, v interface{}) {
			if k, ok := index[name]; ok && !containsValue(vars[k].Values, v) {
				vars[k].Values = append(vars[k].Values, v)
			}
		})
		calculatedNames(entry.Condition, func(name string) {
			if k, ok := index[name]; ok {
				vars[k].numeric = true
			}
		})
	}
	return vars
}

var comparisons = map[string]bool{"==": true, "!=": true, "<": true, "<=": true, ">": true, ">=": true}

// comparedLiterals calls add for every comparison of a name with a literal
// in node (level > 2, "dev" == env).
func comparedLiterals(node ast.Node, add func(name string, v interface{})) {
	switch n := node.(type) {
	case *ast.BinaryOp:
		if comparisons[n.Operator] {
			if id, ok := n.Left.(*ast.Identifier); ok {
				if v, ok := literalValue(n.Right); ok {
					add(id.Name, v)
				}
			}
			if id, ok := n.Right.(*ast.Identifier); ok {
				if v, ok := literalValue(n.Left); ok {
					add(id.Name, v)
				}
			}
		}
		comparedLiterals(n.Left, add)
		comparedLiterals(n.Right, add)
	case *ast.UnaryOp:
		comparedLiterals(n.Operand, add)
	case *ast.IfExpr:
		comparedLiterals(n.Cond, add)
		comparedLiterals(n.Then, add)
		comparedLiterals(n.Else, add)
	}
}

// arithmetic are the operators that only take numbers (+ also joins strings).
var arithmetic = map[string]bool{"-": true, "*": true, "/": true, "%": true, "^": true}

// calculatedNames calls add for every name that is an operand of an
// arithmetic operator in node.
func calculatedNames(node ast.Node, add func(name string)) {
	switch n := node.(type) {
	case *ast.BinaryOp:
		for _, side := range []ast.Node{n.Left, n.Right} {
			if id, ok := side.(*ast.Identifier); ok && arithmetic[n.Operator] {
				add(id.Name)
			}
			calculatedNames(side, add)
		}
	case *ast.UnaryOp:
		calculatedNames(n.Operand, add)
	case *ast.IfExpr:
		calculatedNames(n.Cond, add)
		calculatedNames(n.Then, add)
		calculatedNames(n.Else, add)
	}
}

// literalValue is the value of a literal (a negative number is a minus
// applied to one).
func literalValue(node ast.Node) (interface{}, bool) {
	switch n := node.(type) {
	case *ast.NumberLiteral:
		return n.Value, true
	case *ast.StringLiteral:
		return n.Value, true
	case *ast.BooleanLiteral:
		return n.Value, true
	case *ast.UnaryOp:
		if lit, ok := n.Operand.(*ast.NumberLiteral); ok && n.Operator == "-" {
			switch v := lit.Value.(type) {
			case int64:
				return -v, true
			case float64:
				return -v, true
			}
		}
	}
	return nil, false
}

func containsValue(list []interface{}, v interface{}) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}

// ConditionState is whether the condition of a layer listed in @layers held.
type ConditionState struct {
	Layer  string `json:"layer"`
	Active bool   `json:"active"`
	// Error is why the condition could not be evaluated (the layer is then
	// not active).
	Error string `json:"error,omitempty"`
}

// ConditionStates evaluates every @layers condition with the variables set
// so far (SetVar), as Load does.
func (i *Interpreter) ConditionStates(program *ast.Program) []ConditionState {
	if program.LayersDirective == nil {
		return nil
	}
	states := []ConditionState{}
	for _, entry := range program.LayersDirective.Layers {
		if entry.Condition == nil {
			continue
		}
		active, err := i.evalCondition(entry)
		state := ConditionState{Layer: entry.Name, Active: active}
		if err != nil {
			var rerr *RuntimeError
			if errors.As(err, &rerr) {
				state.Error = rerr.Message
			} else {
				state.Error = err.Error()
			}
		}
		states = append(states, state)
	}
	return states
}

// evalCondition evaluates the condition of an @layers entry.
func (i *Interpreter) evalCondition(entry ast.LayerEntry) (bool, error) {
	result, err := i.Eval(entry.Condition, i.localEnv)
	if err != nil {
		return false, fmt.Errorf("error evaluating condition for layer '%s': %w", entry.Name, err)
	}
	active, ok := result.(bool)
	if !ok {
		return false, i.error(entry.Condition, fmt.Sprintf("condition for layer '%s' must evaluate to a boolean, got %s", entry.Name, typeName(result)))
	}
	return active, nil
}
