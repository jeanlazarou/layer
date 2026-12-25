//go:build js && wasm

// Command wasm exposes the Layer interpreter to JavaScript. Every exported
// function takes source text and returns a JSON string, so the browser side
// only has to JSON.parse it:
//
//	executeLayer(source, appStateJSON?) → runner.Result
//	describeLayer(source, varsJSON?)    → runner.DescribeResult
//	conditionGrid(source, gridJSON)     → runner.GridResult
//	parseLayerFile(source)              → {success, errors, enabledLayers, conditions, declaredLayers, layers, purity, blendMode, blendModes, mainExpression}
//
// appStateJSON drives an app (a program whose main expression is app(...)):
// {"model": <model from a previous result>, "messages": [<message>, ...]}.
// Without it, an app starts from its init. {"preview": true} runs the
// program without lasting effects (runner.Options.Preview), for any program.
//
// The variables @layers conditions read (the CLI's -D) are given as
// {"vars": {"name": <value>, ...}} to all three; the ones not given start at
// their default (runner.Options.DefaultVars). gridJSON is {"vars": ...,
// "x": {"name", "values": [...]}, "y": {...}}.
package main

import (
	"encoding/json"
	"fmt"
	"syscall/js"

	"github.com/jeanlazarou/layer/pkg/interpreter"
	"github.com/jeanlazarou/layer/pkg/runner"
	"github.com/jeanlazarou/layer/pkg/sourcefile"
)

func toJSON(v interface{}) string {
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprintf(`{"success":false,"errors":[{"kind":"internal","message":%q}]}`, err.Error())
	}
	return string(b)
}

func errorJSON(msg string) string {
	return toJSON(map[string]interface{}{
		"success": false,
		"errors":  []runner.Issue{{Kind: "internal", Message: msg}},
	})
}

// appState is the optional second argument of executeLayer.
type appState struct {
	Model    json.RawMessage            `json:"model"`
	Messages []json.RawMessage          `json:"messages"`
	Preview  bool                       `json:"preview"`
	Vars     map[string]json.RawMessage `json:"vars"`
}

// decodeVars turns condition variables from JSON into Layer values (data.go:
// integers stay integers).
func decodeVars(raw map[string]json.RawMessage) (map[string]interface{}, error) {
	vars := make(map[string]interface{}, len(raw))
	for name, value := range raw {
		v, err := interpreter.DecodeData(string(value))
		if err != nil {
			return nil, fmt.Errorf("variable %s: %v", name, err)
		}
		vars[name] = v
	}
	return vars, nil
}

// argJSON decodes the optional JSON argument args[n] into v.
func argJSON(args []js.Value, n int, v interface{}) error {
	if len(args) <= n || args[n].Type() != js.TypeString {
		return nil
	}
	return json.Unmarshal([]byte(args[n].String()), v)
}

func executeLayer(this js.Value, args []js.Value) interface{} {
	if len(args) < 1 {
		return errorJSON("executeLayer expects source code")
	}
	var state appState
	if err := argJSON(args, 1, &state); err != nil {
		return errorJSON("invalid app state: " + err.Error())
	}
	opts := runner.Options{DefaultVars: true, Preview: state.Preview}
	if len(state.Model) > 0 && string(state.Model) != "null" {
		opts.Model = string(state.Model)
	}
	for _, msg := range state.Messages {
		opts.Messages = append(opts.Messages, string(msg))
	}
	vars, err := decodeVars(state.Vars)
	if err != nil {
		return errorJSON(err.Error())
	}
	opts.Vars = vars
	return toJSON(runner.Run(args[0].String(), opts))
}

func describeLayer(this js.Value, args []js.Value) interface{} {
	if len(args) < 1 {
		return errorJSON("describeLayer expects source code")
	}
	var state struct {
		Vars map[string]json.RawMessage `json:"vars"`
	}
	if err := argJSON(args, 1, &state); err != nil {
		return errorJSON("invalid options: " + err.Error())
	}
	vars, err := decodeVars(state.Vars)
	if err != nil {
		return errorJSON(err.Error())
	}
	return toJSON(runner.Describe(args[0].String(), runner.Options{Vars: vars, DefaultVars: true}))
}

// gridAxis is an axis of conditionGrid's request, in JSON.
type gridAxis struct {
	Name   string            `json:"name"`
	Values []json.RawMessage `json:"values"`
}

func (a gridAxis) decode() (runner.GridAxis, error) {
	axis := runner.GridAxis{Name: a.Name, Values: make([]interface{}, len(a.Values))}
	for i, raw := range a.Values {
		v, err := interpreter.DecodeData(string(raw))
		if err != nil {
			return axis, fmt.Errorf("axis %s: %v", a.Name, err)
		}
		axis.Values[i] = v
	}
	return axis, nil
}

func conditionGrid(this js.Value, args []js.Value) interface{} {
	if len(args) != 2 {
		return errorJSON("conditionGrid expects source code and a grid")
	}
	var req struct {
		Vars map[string]json.RawMessage `json:"vars"`
		X    gridAxis                   `json:"x"`
		Y    gridAxis                   `json:"y"`
	}
	if err := argJSON(args, 1, &req); err != nil {
		return errorJSON("invalid grid: " + err.Error())
	}
	vars, err := decodeVars(req.Vars)
	if err != nil {
		return errorJSON(err.Error())
	}
	x, err := req.X.decode()
	if err != nil {
		return errorJSON(err.Error())
	}
	y, err := req.Y.decode()
	if err != nil {
		return errorJSON(err.Error())
	}
	return toJSON(runner.ConditionGrid(args[0].String(), runner.Options{Vars: vars, DefaultVars: true}, x, y))
}

func parseLayerFile(this js.Value, args []js.Value) (result interface{}) {
	if len(args) != 1 {
		return errorJSON("parseLayerFile expects source code")
	}
	defer func() {
		if r := recover(); r != nil {
			result = errorJSON(fmt.Sprintf("parser panic: %v", r))
		}
	}()

	file, err := sourcefile.Split(args[0].String())
	if err != nil {
		return toJSON(map[string]interface{}{"success": false, "errors": runner.Issues(err)})
	}
	return toJSON(struct {
		Success bool           `json:"success"`
		Errors  []runner.Issue `json:"errors"`
		*sourcefile.File
	}{true, []runner.Issue{}, file})
}

func main() {
	js.Global().Set("executeLayer", js.FuncOf(executeLayer))
	js.Global().Set("describeLayer", js.FuncOf(describeLayer))
	js.Global().Set("conditionGrid", js.FuncOf(conditionGrid))
	js.Global().Set("parseLayerFile", js.FuncOf(parseLayerFile))

	// Keep the Go runtime alive so the exported functions stay callable.
	select {}
}
