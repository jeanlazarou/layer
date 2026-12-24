package interpreter

import (
	"sort"

	"github.com/jeanlazarou/layer/pkg/ast"
)

// LayerInfo describes one active layer of a loaded program.
type LayerInfo struct {
	Name    string   `json:"name"`
	Pure    bool     `json:"pure"`
	Defines []string `json:"defines"` // names this program's source defines in the layer (sorted)
}

// Resolution describes how one user-defined name resolves through the stack.
type Resolution struct {
	Name string `json:"name"`
	// Layers lists every active layer defining the name, top of the stack
	// first. With the override blend mode, Layers[0] answers unqualified
	// calls; other modes combine all of them.
	Layers []string `json:"layers"`
	// Mode is the blend mode that applies to this name.
	Mode string `json:"mode"`
}

// Reference is a layer-level name used by a definition or by the main
// expression (locals are not references). Several uses of the same name in
// one body are reported once.
type Reference struct {
	Name string `json:"name"`
	// Qualifier is the layer named in core.f; empty for an unqualified name.
	Qualifier string `json:"qualifier,omitempty"`
	// Targets are the layers whose definitions answer the reference, top of
	// the stack first: one under override (or when qualified), every
	// definer under a combining mode, none when nothing defines the name.
	Targets []string `json:"targets"`
	// Call is false when the name is only used as a value, e.g. passed to
	// another function: map(xs, double).
	Call   bool `json:"call"`
	Count  int  `json:"count"`
	Line   int  `json:"line"` // first use
	Column int  `json:"column"`
	// Uses are the positions of every use, in source order: where the name
	// starts, or the qualifier for core.f. The editor rewrites them when a
	// reference is re-patched to another layer.
	Uses []Position `json:"uses"`
}

// Position is a line and column of the program's source (1-based; columns
// count runes, as the lexer does).
type Position struct {
	Line   int `json:"line"`
	Column int `json:"column"`
}

// Definition is one function an active layer of the program's source
// defines, with the names its body refers to.
type Definition struct {
	Layer  string      `json:"layer"`
	Name   string      `json:"name"`
	Params []string    `json:"params"`
	Line   int         `json:"line"`
	Column int         `json:"column"`
	Refs   []Reference `json:"refs"`
}

// Description is a static picture of a loaded program's layer stack, used
// by the visual editor's resolution and graph views.
type Description struct {
	BlendMode   string       `json:"blendMode"` // the default mode; see Resolution.Mode per name
	Layers      []LayerInfo  `json:"layers"`    // bottom of the stack first
	Resolutions []Resolution `json:"resolutions"`
	// Definitions is the call graph: every definition of the active
	// layers, in source order.
	Definitions []Definition `json:"definitions"`
	// Main lists the names the main expression refers to.
	Main []Reference `json:"main"`
}

// Describe reports the layer stack of a program previously passed to Load
// (or Execute).
func (i *Interpreter) Describe(program *ast.Program) Description {
	lc := i.layerContext

	defined := make(map[string]map[string]bool) // layer → names defined in source
	allNames := make(map[string]bool)
	active := make(map[string]bool)
	for _, l := range lc.GetLayers() {
		active[l] = true
	}
	for _, decl := range program.LayerDeclarations {
		if !active[decl.LayerName] {
			continue
		}
		for _, def := range decl.Definitions {
			if fd, ok := def.(*ast.FunctionDef); ok {
				if defined[decl.LayerName] == nil {
					defined[decl.LayerName] = make(map[string]bool)
				}
				defined[decl.LayerName][fd.Name] = true
				allNames[fd.Name] = true
			}
		}
	}

	mode := lc.GetBlendMode()
	if mode == "" {
		mode = "override"
	}
	d := Description{BlendMode: mode, Layers: []LayerInfo{}, Resolutions: []Resolution{}, Definitions: []Definition{}, Main: []Reference{}}

	for _, name := range lc.GetLayers() {
		info := LayerInfo{Name: name, Pure: lc.IsPureLayer(name), Defines: []string{}}
		for fn := range defined[name] {
			info.Defines = append(info.Defines, fn)
		}
		sort.Strings(info.Defines)
		d.Layers = append(d.Layers, info)
	}

	names := make([]string, 0, len(allNames))
	for n := range allNames {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		d.Resolutions = append(d.Resolutions, Resolution{Name: n, Layers: lc.LayersDefining(n), Mode: lc.BlendModeFor(n)})
	}

	// The call graph. A layer defining a name twice keeps the last
	// definition, as at runtime.
	at := make(map[string]int) // "layer.name" → index in d.Definitions
	for _, decl := range program.LayerDeclarations {
		if !active[decl.LayerName] {
			continue
		}
		for _, def := range decl.Definitions {
			fd, ok := def.(*ast.FunctionDef)
			if !ok {
				continue
			}
			entry := Definition{
				Layer: decl.LayerName, Name: fd.Name, Params: append([]string{}, fd.Params...),
				Line: fd.Line, Column: fd.Column,
				Refs: i.references(fd, decl.LayerName, fd.Name),
			}
			key := decl.LayerName + "." + fd.Name
			if idx, seen := at[key]; seen {
				d.Definitions[idx] = entry
			} else {
				at[key] = len(d.Definitions)
				d.Definitions = append(d.Definitions, entry)
			}
		}
	}
	if program.MainExpression != nil {
		d.Main = i.references(program.MainExpression, "", "")
	}
	return d
}

// references lists the layer-level names node refers to, in order of first
// use. layer and name identify the definition node belongs to (empty for
// the main expression): they decide where recursion resolves.
func (i *Interpreter) references(node ast.Node, layer, name string) []Reference {
	refs := []Reference{}
	index := make(map[string]int) // "qualifier.name" → index in refs
	c := &checker{interp: i, seen: make(map[string]bool), layer: layer, knownLayers: map[string]bool{}}
	c.onRef = func(n ast.Node, qualifier, ref string, call bool) {
		key := qualifier + "." + ref
		pos := n.Pos()
		use := Position{Line: pos.Line, Column: pos.Column}
		if idx, ok := index[key]; ok {
			refs[idx].Count++
			refs[idx].Call = refs[idx].Call || call
			refs[idx].Uses = append(refs[idx].Uses, use)
			return
		}
		index[key] = len(refs)
		refs = append(refs, Reference{
			Name: ref, Qualifier: qualifier, Targets: i.targets(layer, name, qualifier, ref),
			Call: call, Count: 1, Line: pos.Line, Column: pos.Column, Uses: []Position{use},
		})
	}
	// Variables seeded with SetVar are in scope everywhere, as in check.
	var globals *scope
	for g := range i.localEnv {
		globals = globals.with(g)
	}
	c.walk(node, globals)
	return refs
}

// targets reports which layers answer a reference to qualifier.ref made by
// fromLayer's definition of fromName, following lookupWithBlend.
func (i *Interpreter) targets(fromLayer, fromName, qualifier, ref string) []string {
	lc := i.layerContext
	if qualifier != "" {
		if _, err := lc.GetLayerValue(qualifier, ref); err != nil {
			return []string{}
		}
		return []string{qualifier}
	}
	layers := lc.LayersDefining(ref)
	if len(layers) == 0 {
		return []string{}
	}
	if len(layers) == 1 || lc.BlendModeFor(ref) == "override" {
		return layers[:1] // the top definition; recursion re-enters the top (open recursion)
	}
	// A combining mode applies once per outermost call: recursion from a
	// participating layer stays in that layer.
	if fromName == ref {
		for _, l := range layers {
			if l == fromLayer {
				return []string{l}
			}
		}
	}
	return layers
}
