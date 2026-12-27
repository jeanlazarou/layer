package interpreter

// Env holds the local names in scope (parameters, let and pattern bindings),
// innermost first. An Env never changes: binding a name makes a new one that
// points to the old, so closures share their scope instead of copying it.
// nil is the empty scope; the program's variables (Interpreter.localEnv) are
// looked up after it.
type Env struct {
	name  string
	value interface{}
	outer *Env
}

func (e *Env) bind(name string, value interface{}) *Env {
	return &Env{name: name, value: value, outer: e}
}

// lookup finds a local name, or one of the program's variables.
func (i *Interpreter) lookup(env *Env, name string) (interface{}, bool) {
	for e := env; e != nil; e = e.outer {
		if e.name == name {
			return e.value, true
		}
	}
	val, found := i.localEnv[name]
	return val, found
}
