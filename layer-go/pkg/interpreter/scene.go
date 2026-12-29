package interpreter

import (
	"fmt"
	"maps"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/jeanlazarou/layer/pkg/layers"
)

// Pictures. A shape is a plain record, so any layer can change one:
// {s | x: -s.x}. The constructors fill in every field, because a record
// update only replaces fields that exist: an effect then works on any shape.
// x and y are the shape's centre, and (0, 0) is the centre of the scene, with
// y growing downwards; colours are hue (0-360), sat and light (0-100).

// shapeDefaults are the fields every shape has.
var shapeDefaults = map[string]interface{}{
	"x": int64(0), "y": int64(0),
	"hue": int64(0), "sat": int64(0), "light": int64(100), "alpha": int64(1),
	"rotate": int64(0), "scale": int64(1), "glow": int64(0),
}

// shapeKinds are the fields of its own each kind of shape adds.
var shapeKinds = map[string]map[string]interface{}{
	"circle": {"size": int64(20)}, // radius
	"rect":   {"width": int64(40), "height": int64(40)},
	"line":   {"dx": int64(40), "dy": int64(0), "thickness": int64(2)}, // from x, y to x + dx, y + dy
	"label":  {"text": "", "size": int64(40)},
}

func shapeFields(kind string) []string {
	var fields []string
	for f := range shapeKinds[kind] {
		fields = append(fields, f)
	}
	sort.Strings(fields)
	return append(fields, "x", "y", "hue", "sat", "light", "alpha", "rotate", "scale", "glow")
}

func shapeConstructor(kind string) func(...interface{}) (interface{}, error) {
	template := map[string]interface{}{"shape": kind}
	maps.Copy(template, shapeDefaults)
	maps.Copy(template, shapeKinds[kind])
	return func(args ...interface{}) (interface{}, error) {
		if len(args) != 1 {
			return nil, fmt.Errorf("%s expects 1 argument, a record of %s", kind, strings.Join(shapeFields(kind), ", "))
		}
		given, ok := args[0].(map[string]interface{})
		if !ok {
			return nil, fmt.Errorf("%s expects a record, got %s", kind, typeName(args[0]))
		}
		shape := maps.Clone(template)
		unknown := "" // the first one, in alphabetical order
		for f, v := range given {
			if _, known := shape[f]; known && f != "shape" {
				shape[f] = v
			} else if unknown == "" || f < unknown {
				unknown = f
			}
		}
		if unknown != "" {
			return nil, fmt.Errorf("%s: unknown field '%s' (fields: %s)", kind, unknown, strings.Join(shapeFields(kind), ", "))
		}
		if err := checkShape(shape, kind); err != nil {
			return nil, err
		}
		if text, ok := shape["text"]; ok {
			shape["text"] = Show(text)
		}
		return shape, nil
	}
}

// checkShape reports a missing field or one that isn't a number. where names
// the shape in the message.
func checkShape(shape map[string]interface{}, where string) error {
	kind, _ := shape["shape"].(string)
	fields, known := shapeAllFields[kind]
	if !known {
		return fmt.Errorf("%s is not a shape: build one with circle, rect, line or label", where)
	}
	for _, f := range fields {
		v, ok := shape[f]
		if !ok {
			return fmt.Errorf("%s has no '%s': build shapes with %s({…}), which fills in every field", where, f, kind)
		}
		if f != "text" && toFloat64(v) == nil {
			return fmt.Errorf("%s: %s must be a number, got %s", where, f, typeName(v))
		}
	}
	return nil
}

// shapeAllFields are the fields of each kind of shape, in a fixed order: a
// shape with several mistakes always gives the same error.
var shapeAllFields = func() map[string][]string {
	all := map[string][]string{}
	for kind := range shapeKinds {
		all[kind] = shapeFields(kind)
	}
	return all
}()

// shapeNumbers are the number fields of each kind of shape.
var shapeNumbers = func() map[string][]string {
	all := map[string][]string{}
	for kind := range shapeKinds {
		all[kind] = slices.DeleteFunc(shapeFields(kind), func(f string) bool { return f == "text" })
	}
	return all
}()

// appendShape writes a shape as JSON. It is not ok when a field is missing
// or isn't a finite number.
func appendShape(data []byte, shape map[string]interface{}) ([]byte, bool) {
	kind, _ := shape["shape"].(string)
	fields, known := shapeNumbers[kind]
	if !known {
		return data, false
	}
	data = append(append(append(data, `{"shape":"`...), kind...), '"')
	for _, f := range fields {
		data = append(append(append(data, ',', '"'), f...), '"', ':')
		switch v := shape[f].(type) {
		case int64:
			data = strconv.AppendInt(data, v, 10)
		case float64:
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return data, false
			}
			data = strconv.AppendFloat(data, v, 'g', -1, 64)
		default:
			return data, false
		}
	}
	if kind == "label" {
		text, ok := shape["text"]
		if !ok {
			return data, false
		}
		data = append(append(data, `,"text":`...), quoteJSON(Show(text))...)
	}
	return append(data, '}'), true
}

const sceneUsage = "scene({shapes: [circle({…}), …]}) — optional: width, height, background: {hue, sat, light}, duration (seconds)"

// scene builds a picture: a component drawn by the editor. Its shapes are
// drawn in order (the last one on top) and may be nested in lists.
func scene(args ...interface{}) (interface{}, error) {
	if len(args) != 1 {
		return nil, fmt.Errorf("scene expects 1 argument: %s", sceneUsage)
	}
	props, ok := args[0].(map[string]interface{})
	if !ok {
		return nil, fmt.Errorf("scene expects a record, got %s: %s", typeName(args[0]), sceneUsage)
	}
	out := map[string]interface{}{"width": int64(800), "height": int64(450), "duration": int64(30)}
	background := map[string]interface{}{"hue": int64(240), "sat": int64(30), "light": int64(6)}
	var shapes []interface{}
	for key, value := range props {
		switch key {
		case "width", "height", "duration":
			if f := toFloat64(value); f == nil || *f <= 0 {
				return nil, fmt.Errorf("scene: %s must be a positive number, got %s", key, ShowNested(value))
			}
			out[key] = value
		case "background":
			given, ok := value.(map[string]interface{})
			if !ok {
				return nil, fmt.Errorf("scene: background must be a record such as {hue: 220, sat: 40, light: 10}, got %s", typeName(value))
			}
			for f, v := range given {
				if _, known := background[f]; !known {
					return nil, fmt.Errorf("scene: unknown background field '%s' (fields: hue, sat, light)", f)
				}
				if toFloat64(v) == nil {
					return nil, fmt.Errorf("scene: background %s must be a number, got %s", f, typeName(v))
				}
				background[f] = v
			}
		case "shapes":
			list, ok := value.([]interface{})
			if !ok {
				return nil, fmt.Errorf("scene: shapes must be a list, got %s", typeName(value))
			}
			shapes = appendFlat(make([]interface{}, 0, len(list)), list)
		default:
			return nil, fmt.Errorf("scene: unknown field '%s' — %s", key, sceneUsage)
		}
	}
	if shapes == nil {
		return nil, fmt.Errorf("scene: shapes is missing — %s", sceneUsage)
	}
	out["background"] = background
	settings, err := EncodeData(out)
	if err != nil {
		return nil, fmt.Errorf("scene: %s", strings.TrimPrefix(err.Error(), "value."))
	}
	data := make([]byte, 0, len(settings)+200*len(shapes))
	data = append(data, settings[:len(settings)-1]...)
	data = append(data, `,"shapes":[`...)
	for k, s := range shapes {
		shape, ok := s.(map[string]interface{})
		if !ok {
			return nil, fmt.Errorf("scene: shapes[%d] is %s, not a shape", k, ShowNested(s))
		}
		if k > 0 {
			data = append(data, ',')
		}
		if data, ok = appendShape(data, shape); !ok {
			where := fmt.Sprintf("shapes[%d]", k)
			err := checkShape(shape, where)
			if err == nil { // every field is there: one is infinite or not a number
				err = CheckData(shape, where)
			}
			return nil, fmt.Errorf("scene: %v", err)
		}
	}
	data = append(data, "]}"...)
	return &UIComponent{
		Type:     "scene",
		Props:    map[string]interface{}{"data": string(data), "count": int64(len(shapes))},
		Children: []interface{}{},
	}, nil
}

// SceneData is the JSON of a scene ({width, height, duration, background,
// shapes}) and a one-line description, when v is one.
func SceneData(v interface{}) (data, summary string, ok bool) {
	c, isComponent := v.(*UIComponent)
	if !isComponent || c.Type != "scene" {
		return "", "", false
	}
	data, _ = c.Props["data"].(string)
	count, _ := c.Props["count"].(int64)
	return data, fmt.Sprintf("<scene: %d shape%s>", count, plural(int(count))), true
}

func defineScene(lc *layers.LayerContext) {
	for kind := range shapeKinds {
		lc.Define(kind, shapeConstructor(kind))
	}
	lc.Define("scene", scene)
}
