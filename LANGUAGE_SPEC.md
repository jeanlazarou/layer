# Layer Language Specification

## Overview

Layer is an experimental purely functional programming language built around the concept of "layer programming". The language allows developers to compose programs from multiple layers, each providing different aspects of functionality.

## Core Concepts

### Layers

A Layer program consists of one or more layers stacked on top of each other. Each layer can:
- Define new functions and values
- Transform or extend definitions from lower layers
- Access and compose with lower layer functionality

**Built-in Layers:**
- `core` (mandatory) - Base functional programming primitives (36 functions)
- `ui` - User interface components and rendering (5 components)
- `debug` - Debugging utilities, logging, and introspection (8 functions)
- `data` - File I/O, JSON, and localStorage with Option pattern (21 functions)

**You can also create your own custom layers!** See [Creating Custom Layers](#creating-custom-layers) below.

### The `@layers` Directive

The `@layers` directive has **four purposes**:

1. **Enable/Disable**: Only layers listed in `@layers [...]` are active. A declared `@layer x { }` block that is
   not listed is *inactive* ("hidden"): its definitions are not loaded and `x.f()` is an error. `core` is always
   active and always at the bottom. A program without an `@layers` directive activates every declared layer.
   A listed layer must be declared in the program, unless it is a built-in one: a misspelled name is an error.
2. **Set Order**: The order in the list determines search priority
3. **Conditional activation** (optional): Each layer can have an `if <expr>` guard
4. **Set Blend Mode** (optional): Controls how functions defined in multiple layers are combined

```layer
@layers [core, middleware, debug]
#        └─ These 3 layers are enabled
#        └─ Search order: debug → middleware → core (right to left)

@layer core { ... }       # ✅ Enabled (in @layers list)
@layer middleware { ... } # ✅ Enabled (in @layers list)
@layer debug { ... }      # ✅ Enabled (in @layers list)
@layer cache { ... }      # ❌ Disabled (NOT in @layers list)
```

### Layer Composition and Ordering

Layers are composed from **bottom to top**, similar to Photoshop layers. The order matters!

```
┌─────────────────┐
│   Top Layer     │ ← Searched FIRST (rightmost in @layers)
├─────────────────┤
│  Middle Layer   │ ← Searched second
├─────────────────┤
│  Bottom Layer   │ ← Searched last (leftmost in @layers)
└─────────────────┘
```

**Layer resolution order**: When you call a function, Layer searches from **right to left** in the `@layers` list:

```layer
@layers [core, middleware, debug]  # Order matters!

@layer core {
  fn compute(x) = x * 2
}

@layer middleware {
  fn compute(x) = core.compute(x) + 1  # Wraps core
}

@layer debug {
  fn compute(x) =
    let result = middleware.compute(x) in
    let _ = log("Result: {result}") in
      result
}

compute(5)  # Calls debug.compute → middleware.compute → core.compute
            # Result: 11 (5 * 2 + 1)
```

**Function resolution**:
1. Call `compute(5)`
2. Search **debug layer** first → Found! Call `debug.compute(5)`
3. Inside debug, calls `middleware.compute(5)` → Found in middleware layer
4. Inside middleware, calls `core.compute(5)` → Found in core layer
5. Core returns `10`, middleware adds `1` = `11`, debug logs and returns `11`

**Each layer can**:
- **Override** functions from lower layers
- **Wrap** lower layer functions with additional behavior (logging, validation, caching)
- **Add** new functionality not present in lower layers
- **Access** any lower layer explicitly (e.g., `core.factorial(n)`)

### Recursion Across Layers (Open Recursion)

**Status**: ✅ **Implemented** (locked in by tests)

Unqualified function calls are **late-bound**: they always resolve through the
full layer stack at call time, even when the call happens *inside* a lower
layer's implementation. This is the same "open recursion" model as virtual
method dispatch in object-oriented languages, and it is what makes the
wrapping pattern compose with recursive functions.

```layer
@layers [core, debug]

@layer core {
  fn fib(n) =
    match n with
    | 0 -> 0
    | 1 -> 1
    | n -> fib(n - 1) + fib(n - 2)   # Unqualified: re-enters the TOP of the stack
}

@layer debug {
  fn fib(n) =
    let _ = log("fib({n})") in
      core.fib(n)
}

fib(4)   # debug.fib logs at EVERY recursion level, not just the first call
```

Because `core.fib`'s recursive calls are unqualified, each one resolves from
the top of the stack and re-enters `debug.fib` — the debug layer traces the
entire recursion tree.

**The escape hatch is explicit qualification.** A layer-qualified call like
`core.fib(n)` is early-bound to that specific layer and never re-enters
higher layers on that call. To make a recursive function *immune* to
overriding (closed recursion), qualify its recursive calls:

```layer
@layer core {
  fn fact(n) =
    match n with
    | 0 -> 1
    | n -> n * core.fact(n - 1)   # Qualified: recursion stays inside core
}
```

With this definition, a wrapping layer's `fact` runs exactly once for the
initial call; the recursion proceeds entirely within `core`.

**Rule of thumb**: use unqualified recursion when you want layers above you
to observe/extend each step (tracing, memoization); use qualified recursion
when the recursion is an implementation detail that must not be intercepted.

### Purely Functional

Layer enforces pure functional programming:
- Immutable data structures
- First-class functions
- No side effects in core (effects handled through layers)
- Pattern matching
- Lazy evaluation support

## Syntax

### Basic Expressions

```layer
# Comments start with #

# Function definition
fn add(x, y) = x + y

# Lambda expressions
λ(x) -> x * 2

# Let bindings
let result = add(5, 3) in
  result * 2

# Pattern matching
match value with
| 0 -> "zero"
| n -> "non-zero"

# Pattern matching with guard clauses
match value with
| n when n < 0 -> "negative"
| 0            -> "zero"
| n            -> "positive"

# Conditional (both branches required; the condition must be a boolean)
if n < 0 then "negative" else "non-negative"

# String interpolation
"fib({n}) = {fib(n)}"
```

### Strings and Interpolation

Double-quoted strings interpolate `{expr}`: the expression is evaluated and its display form inserted.
Strings are inserted as-is; lists and records use literal syntax (`[1, "a"]`, `{name: "Ada"}`).

```layer
let n = 5 in "n squared is {n * n}"   # → "n squared is 25"
```

Rules:

- `{` starts an interpolation unless it is followed by whitespace, a quote, `\`, or `}` — so `"{ }"` and
  JSON-like text such as `"{\"a\": 1}"` stay literal. `\{` is always a literal brace.
- Inside `{…}`, use single-quoted strings: `"{str_concat('a', 'b')}"`.
- Single-quoted strings never interpolate: `'{n}'` is the three characters `{n}`.
- String *patterns* cannot contain interpolation.

### Records: field access and update

```layer
let p = {name: "Ada", box: {w: 2, h: 3}} in
[p.name, p.box.w * p.box.h]      # → ["Ada", 6]

let m = {count: 1, step: 2} in
{m | count: m.count + m.step}    # → {count: 3, step: 2} — a new record; m is unchanged
```

- The fields of a record are evaluated in the order they are written.
- `record.field` reads a field; a missing field is a runtime error that lists the fields the record has.
- `x.name` means a **field** when `x` is a local value (a parameter, `let`, or pattern binding) and a
  **layer** otherwise (`core.factorial`). A local name shadows a layer of the same name.
- `{record | field: value, ...}` (Elm syntax) returns a copy with the listed fields replaced. Every listed
  field must already exist — a misspelled field is an error instead of a silently added one.

### Operators

From the strongest to the weakest:

| Operators | Grouping |
|---|---|
| `f(x)`, `r.field` | |
| `^` | from the right: `2 ^ 3 ^ 2` is `2 ^ (3 ^ 2)`, 512 |
| `-x` | `-2 ^ 2` is `-(2 ^ 2)`, -4 |
| `*`, `/`, `%` | from the left |
| `+`, `-` | from the left: `5 - 2 - 1` is `(5 - 2) - 1` |
| `<`, `>`, `<=`, `>=` | from the left |
| `==`, `!=` | from the left |
| `not x` | `not a == b` is `not (a == b)` |
| `and` | `not a and b` is `(not a) and b` |
| `or` | |

### Commas

The items of a list, the fields of a record, arguments, parameters and layers are separated by commas; one more
after the last item is allowed: `[1, 2,]`. A missing comma is an error: `max(1 2)`.

### Conditionals

`if <cond> then <a> else <b>` is an expression. `if`, `then` and `else` are soft keywords. Only the taken
branch is evaluated; a non-boolean condition is a runtime error.

### Data Types

```layer
# Numbers
42
3.14

# Strings
"hello world"

# Booleans
true
false

# Lists
[1, 2, 3, 4]

# Records
{ name: "Layer", version: 1.0 }

# Tuples
(1, "hello", true)
```

### Partial Application

**Status**: ✅ **Implemented**

Any function call argument can be replaced with `?` to produce a partially applied function. The call is desugared at **parse time** into a lambda — no runtime overhead, no new evaluation rules.

```layer
fn add(x, y) = x + y

let add5   = add(5, ?) in   # fn(__h0) = add(5, __h0)
let addTo3 = add(?, 3) in   # fn(__h0) = add(__h0, 3)

add5(3)    # → 8
addTo3(5)  # → 8
```

#### Multiple holes

Each `?` becomes a separate parameter, left to right:

```layer
fn combine(a, b, c) = a + b + c

let f = combine(?, 10, ?) in   # fn(__h0, __h1) = combine(__h0, 10, __h1)
f(1, 100)  # → 111
```

#### With higher-order functions

Partial application composes naturally with `map`, `filter`, and `fold`:

```layer
fn lt(a, b) = a < b

map(add(1, ?),   [10, 20, 30])      # → [11, 21, 31]
filter(lt(?, 5), [1, 3, 7, 2, 8])  # → [1, 3, 2]
```

#### Chained partial application

The result of a partial application can itself be partially applied:

```layer
fn add3(a, b, c) = a + b + c

let step1 = add3(1, ?, ?) in   # 2-param function
let step2 = step1(2, ?)    in   # 1-param function
step2(3)                         # → 6
```

#### Desugaring rule

`f(e1, ?, e2, ?)` is syntactic sugar for a lambda with two fresh parameters:

```layer
fn(p1, p2) = f(e1, p1, e2, p2)
```

The generated parameter names are internal to the parser and begin with a null byte — a character the lexer cannot produce from source text. They are structurally impossible to type, so there is no risk of conflict with any user-defined name.

#### `?` vs `_`

| Symbol | Meaning | Where valid |
|---|---|---|
| `_` | Wildcard — match anything, discard | Pattern position (inside `match`) |
| `?` | Hole — fill this argument in later | Expression position (call arguments) |

Same visual weight, distinct roles, never appear in the same syntactic position.

### Pattern Matching

Pattern matching is the primary control flow mechanism. Cases are tried in order; the first matching case runs.

#### Basic patterns

```layer
fn describe(x) =
    match x with
    | 0    -> "zero"
    | 1    -> "one"
    | n    -> "other"   # identifier pattern — binds x to n
    | _    -> "ignored" # wildcard — never reached here, but valid
```

#### Guard clauses

**Status**: ✅ **Implemented**

A `when` clause after the pattern adds a boolean condition. The case only matches if both the pattern matches **and** the guard evaluates to `true`. If the guard is `false`, the next case is tried.

```layer
fn classify(n) =
    match n with
    | n when n < 0   -> "negative"
    | 0              -> "zero"
    | n when n > 100 -> "large"
    | n              -> "positive"
```

Guards can reference variables bound by the pattern:

```layer
fn first_is_one(list) =
    match list with
    | [h, ...rest] when h == 1 -> "starts with one"
    | [h, ...rest]             -> "other"
    | []                       -> "empty"
```

If a guard expression evaluates to a non-boolean value, a runtime error is raised.

#### List patterns

```layer
fn sum(lst) =
    match lst with
    | []           -> 0
    | [h, ...tail] -> h + sum(tail)
```

#### Record patterns

**Status**: ✅ **Implemented**

Record patterns destructure records by field name. Each field value is itself a sub-pattern. Matching is **partial** — the value may have extra fields that the pattern does not mention.

```layer
fn greet(person) =
    match person with
    | {name: n} -> str_concat("Hello, ", n)

greet({name: "Alice", age: 30})  # → "Hello, Alice"
```

Multiple fields:

```layer
fn describe(p) =
    match p with
    | {name: n, age: a} -> str_concat(n, str_concat(" is ", to_string(a)))

describe({name: "Bob", age: 25})  # → "Bob is 25"
```

Field values can be any sub-pattern, including literals:

```layer
match {status: "active", id: 42} with
| {status: "active", id: n} -> n    # → 42
| {status: _}               -> 0
```

Record patterns compose with guard clauses:

```layer
fn classify(person) =
    match person with
    | {age: a} when a < 18 -> "minor"
    | {age: a} when a < 65 -> "adult"
    | {age: a}             -> "senior"
```

If a field named in the pattern does not exist in the value, the case is skipped (falls through to the next case).

A pattern gives a name to one part of the value only: `[x, x]` and `{a: x, b: x}` are errors. `_` can be repeated.

### Layer Declarations

The `@layers` directive **enables** specific layers and sets their **order**. Only enabled layers are active!

```layer
# Enable ONLY these layers (in this order)
@layers [core, ui, debug]

# Define layer-specific code
@layer core {
  fn factorial(n) =
    match n with
    | 0 -> 1
    | n -> n * factorial(n - 1)
}

@layer ui {
  # UI layer can reference core functions
  fn render_result(n) =
    view({ children: [text("Factorial of {n} is {factorial(n)}")] })
}

@layer debug {
  # Debug layer can wrap core functions.
  # A function body is ONE expression: sequence steps with `let _ = ... in`.
  fn factorial(n) =
    let _ = log("Computing factorial of {n}") in
    let result = core.factorial(n) in
    let _ = log("Result: {result}") in
      result
}

# Declared but NOT listed in @layers: inactive ("hidden")
@layer audit {
  fn save_result(n, result) = result
}

# audit.save_result(1, 1) is rejected: layer 'audit' is not active
```

**Important**: You can define layers in `@layer` blocks but they're only active if listed in `@layers [...]`.

**A layer body contains only `fn` definitions.** Anything else is a parse error — most often the tail of the
previous function written as if it were a statement:

```layer
fn f(x) =
  let r = g(x) in
  log(r)
  r          # ✗ parsed as a separate definition → "expected 'fn' in @layer block"
```

Write it as one expression: `let r = g(x) in let _ = log(r) in r`.

### Main Expression

After defining layers, you write a **main expression** - code that executes outside any layer definition. This is the entry point of your program.

```layer
@layers [core, ui]

@layer core {
  fn factorial(n) = ...
}

@layer ui {
  fn page() = view({...})
}

# Main expression - executes when program runs
render(page())
```

**Key points about the main expression**:

1. **It's where execution starts** - After all layers are defined, the main expression runs
2. **It's impure** - The main expression typically causes side effects (output, rendering, I/O)
3. **It has access to all enabled layers** - Can call functions from any layer in `@layers [...]`
4. **It's evaluated once** - Not inside a function, runs directly when the program executes

**Examples**:

```layer
# Example 1: Output a calculation
@layers [core]

@layer core {
  fn fibonacci(n) = if n <= 1 then n else fibonacci(n-1) + fibonacci(n-2)
}

fibonacci(10)  # Main expression - outputs: 55
```

```layer
# Example 2: Render UI
@layers [core, ui]

@layer core {
  fn square(x) = x * x
}

@layer ui {
  fn calculator() = view({...})
}

render(calculator())  # Main expression - renders UI to screen
```

```layer
# Example 3: Multiple operations in main expression
@layers [core, data, debug]

@layer core {
  fn process(x) = x * 2
}

let input = data.read_file("input.txt") in
let result = core.process(data.unwrap(input, "0")) in
debug.log("Result: {result}")
result  # Main expression returns this value
```

**Purity of main expression**:

The main expression is **inherently impure** because:
- It causes observable effects (output to console, file system, screen)
- It's the boundary between pure computation and the external world
- It's where `render()`, `print()`, file I/O, etc. actually execute

Think of the main expression as Layer's equivalent to:
- Haskell's `main :: IO ()`
- Python's `if __name__ == "__main__":`
- C's `int main() { ... }`

It's the **impure entry point** that orchestrates pure functions.

### Enabling and Disabling Layers

Layers can be selectively enabled for different scenarios:

#### Development vs Production

```layer
# Development mode - all debugging enabled
@layers [core, validation, auth, debug, profiling]

# OR

# Production mode - debugging disabled
@layers [core, validation, auth]

# Same code, different layer configuration!
@layer core {
  fn process_payment(amount, card) = ...
}

@layer validation {
  fn process_payment(amount, card) =
    if amount <= 0 then "Invalid amount"
    else core.process_payment(amount, card)
}

@layer debug {
  fn process_payment(amount, card) =
    debug.log("Processing payment: ${amount}")
    validation.process_payment(amount, card)
}

@layer profiling {
  fn process_payment(amount, card) =
    debug.benchmark("payment",
      fn() = debug.process_payment(amount, card))
}
```

**In development**: Payment is validated, logged, and profiled

**In production**: Payment is only validated (no logging overhead)

#### Testing Different Layer Combinations

```layer
# Test 1: Without caching
@layers [core, validation]

# Test 2: With caching
@layers [core, validation, cache]

# Test 3: With caching but no validation (measure raw performance)
@layers [core, cache]

@layer core {
  fn expensive_query(id) = ...  # Database query
}

@layer validation {
  fn expensive_query(id) =
    if id < 0 then "Invalid ID"
    else core.expensive_query(id)
}

@layer cache {
  fn expensive_query(id) =
    let cached = data.get("query_{id}") in
    match cached with
    | data.Some(result) -> result
    | data.None() ->
        let result = validation.expensive_query(id) in
        data.set("query_{id}", result)
        result
}
```

#### Feature Flags via Layers

```layer
# Feature flag: Enable experimental UI
@layers [core, ui_experimental]

# OR

# Stable UI
@layers [core, ui_stable]

@layer core {
  fn get_users() = [{name: "Alice"}, {name: "Bob"}]
}

@layer ui_stable {
  fn render_users() =
    view({
      children: [text({content: "User List"})]
    })
}

@layer ui_experimental {
  fn render_users() =
    view({
      children: [
        text({content: "User List (Beta)"}),
        button({label: "Export", on_click: "export_users"})
      ]
    })
}
```

Switch between features just by changing `@layers`!

#### Conditional Layer Loading

```layer
# Mobile version - no data layer (offline-first)
@layers [core, ui, cache]

# OR

# Desktop version - full data sync
@layers [core, ui, cache, data, sync]

@layer sync {
  fn save_document(doc) =
    # Save locally first
    let local_save = cache.save_document(doc) in
    # Then sync to server
    data.write_json("documents/{doc.id}.json", doc)
    local_save
}
```

### Creating Custom Layers

**You can create your own layers for any purpose!** Custom layers let you organize cross-cutting concerns and add domain-specific functionality.

#### Example: Validation Layer

```layer
@layers [core, validation, ui]

@layer core {
  fn divide(x, y) = x / y
  fn process_user(name, age) = {name: name, age: age}
}

@layer validation {
  # Wrap core functions with validation
  fn divide(x, y) =
    if y == 0 then
      "Error: Division by zero"
    else
      core.divide(x, y)

  fn process_user(name, age) =
    if str_length(name) < 2 then
      "Error: Name too short"
    else if age < 0 || age > 150 then
      "Error: Invalid age"
    else
      core.process_user(name, age)
}

# Now all functions are automatically validated!
divide(10, 0)  # "Error: Division by zero"
divide(10, 2)  # 5.0
process_user("A", 25)  # "Error: Name too short"
process_user("Alice", 25)  # {name: "Alice", age: 25}
```

#### Example: Caching Layer

```layer
@layers [core, cache]

@layer core {
  fn expensive_computation(n) =
    # Simulate expensive work
    fold(fn(acc, x) = acc + x, 0, range(0, n))
}

@layer cache {
  # Cache results to avoid recomputation
  # (In real implementation, would use mutable storage at edges)
  fn expensive_computation(n) =
    let cache_key = "compute_{n}" in
    let cached = data.get(cache_key) in
    match cached with
    | data.Some(value) ->
        debug.log("Cache hit for {n}")
        to_float(value)
    | data.None() ->
        debug.log("Cache miss for {n}")
        let result = core.expensive_computation(n) in
        data.set(cache_key, to_string(result))
        result
}

expensive_computation(1000)  # Slow - computes
expensive_computation(1000)  # Fast - from cache!
```

#### Example: Authorization Layer

```layer
@layers [core, auth, ui]

@layer core {
  fn delete_user(user_id) = ...
  fn get_salary(user_id) = ...
  fn get_profile(user_id) = ...
}

@layer auth {
  # Protect sensitive operations
  fn delete_user(user_id) =
    let current_user = data.get("current_user") in
    match current_user with
    | data.Some(user) ->
        if user == "admin" then
          core.delete_user(user_id)
        else
          "Error: Unauthorized"
    | data.None() ->
        "Error: Not logged in"

  fn get_salary(user_id) =
    # Only managers and self can see salary
    let current_user = data.get("current_user") in
    if current_user == data.Some("manager") || current_user == data.Some(user_id) then
      core.get_salary(user_id)
    else
      "Error: Unauthorized"

  # get_profile is public - don't override, use core version
}

delete_user("123")  # "Error: Not logged in" (no override in auth)
get_salary("123")   # Protected by auth layer
get_profile("123")  # Uses core directly (not overridden)
```

#### Example: Internationalization (i18n) Layer

```layer
@layers [core, i18n, ui]

@layer core {
  fn greet(name) = "Hello, {name}!"
  fn error_message(code) =
    match code with
    | 404 -> "Not found"
    | 500 -> "Server error"
    | _ -> "Unknown error"
}

@layer i18n {
  fn get_lang() = data.unwrap(data.get("language"), "en")

  fn greet(name) =
    match get_lang() with
    | "es" -> "¡Hola, {name}!"
    | "fr" -> "Bonjour, {name}!"
    | "de" -> "Hallo, {name}!"
    | _ -> core.greet(name)  # Default to English

  fn error_message(code) =
    let base = core.error_message(code) in
    match get_lang() with
    | "es" ->
        match code with
        | 404 -> "No encontrado"
        | 500 -> "Error del servidor"
        | _ -> "Error desconocido"
    | "fr" ->
        match code with
        | 404 -> "Pas trouvé"
        | 500 -> "Erreur du serveur"
        | _ -> "Erreur inconnue"
    | _ -> base
}

# Change language
data.set("language", "es")
greet("María")  # "¡Hola, María!"
error_message(404)  # "No encontrado"
```

### Layer Ordering Strategies

**Order matters!** Choose the right order based on what you want each layer to see:

#### Strategy 1: Validation Before Caching
```layer
@layers [core, validation, cache]
# validation wraps core, cache wraps validation
# Result: Only valid results get cached
```

#### Strategy 2: Caching Before Validation
```layer
@layers [core, cache, validation]
# cache wraps core, validation wraps cache
# Result: Cache bypasses validation (faster but potentially unsafe)
```

#### Strategy 3: Multiple Aspects
```layer
@layers [core, validation, auth, cache, logging, ui]
# Execution order for function calls:
# ui → logging → cache → auth → validation → core
```

**General principle**:
- Put **effects** (logging, debugging) at the **top** (wrap everything)
- Put **optimizations** (caching) **after** safety layers (validation, auth)
- Put **business logic** (core) at the **bottom**

### Custom Layer Best Practices

1. **Single Responsibility** - Each layer should have one clear purpose
   ```layer
   # ✅ GOOD
   @layer validation { ... }  # Only validates
   @layer cache { ... }       # Only caches

   # ❌ BAD
   @layer helpers { ... }  # Vague, does everything
   ```

2. **Explicit Layer Access** - Use `layer.function()` to avoid ambiguity
   ```layer
   # ✅ GOOD - Explicit
   fn compute(x) = core.compute(x) + 1

   # ⚠️ OK but unclear
   fn compute(x) = compute(x) + 1  # Which compute?
   ```

3. **Document Layer Order** - Make ordering dependencies clear
   ```layer
   # ✅ GOOD - Documented
   @layers [core, validation, cache]
   # Order: cache wraps validation wraps core
   # Ensures only valid results are cached
   ```

4. **Keep Core Pure** - Only core should be pure logic
   ```layer
   # ✅ GOOD
   @layer core {
     fn calculate(x, y) = x + y  # Pure!
   }

   @layer validation {
     fn calculate(x, y) =  # Can have effects
       data.log("Validating...")
       if y == 0 then "error" else core.calculate(x, y)
   }
   ```

### Layer Override/Composition

```layer
# Access specific layer's version
core.factorial(5)

# Use current layer's version (with all active layers applied)
factorial(5)

# Compose layers explicitly
ui.render_result(5)
```

## Conditional Layer Activation

**Status**: ✅ **Implemented**

Each layer in the `@layers` list can carry an optional `if <expr>` guard. When the condition evaluates to `false` the layer is **completely skipped** — its `@layer` declaration block is never processed and it never appears in the function resolution stack. When it evaluates to `true` the layer is enabled as normal. Omitting the guard is the same as `if true`.

```layer
@layers [core, debug if mode == "development", perf if level > 2]
```

### Syntax

```
@layers [<name> [if <expr>], ...]
```

- `<expr>` is any Layer expression — identifier, comparison, logical operator, etc.
- The expression is evaluated **once**, at program start, before any function call.
- The expression must evaluate to a **boolean**; a non-boolean value is a runtime error.

### Examples

**Literal conditions**

```layer
@layers [core, extra if true]   # extra always enabled
@layers [core, extra if false]  # extra always skipped
```

**Variable-based feature flags**

```layer
@layers [core, debug if mode == "development"]

@layer core  { fn run() = "core"  }
@layer debug { fn run() = "debug" }

# With mode = "development":  run() → "debug"
# With mode = "production":   run() → "core"
```

**Compound conditions**

```layer
@layers [core, verbose if level > 0 and level < 3]
```

**Mixed conditional and unconditional layers**

```layer
@layers [core, debug if false, ui]
# debug is skipped entirely; ui is always active
# function resolution: ui → core
```

### Semantics

- A disabled layer leaves **no trace** in the layer stack — `@which`, `@inspect`, and explicit layer access (e.g., `debug.fn`) will not find it.
- Conditions are evaluated in the interpreter's initial environment, so any variable set via the host API (e.g., `SetVar`) is visible. On the command line, `-D name=value` sets one; a condition that needs a variable without a value is a runtime error (`and`/`or` skip a right side they don't need). The visual editor lists the variables the conditions read and gives each a value, starting at the first value a condition compares it with (see `examples/conditional_shipping.layer`).
- If all conditional layers are disabled, the program continues with only the unconditional layers.

### Use Cases

| Pattern | Example |
|---|---|
| Environment flags | `debug if env == "development"` |
| Feature toggles | `payments if beta_enabled` |
| Platform detection | `mobile_ui if platform == "ios"` |
| Threshold tuning | `verbose if log_level > 2` |

## Layer Blend Modes

**Status**: ✅ **Implemented**

By default, when a function is defined in multiple layers, the **top layer wins** (override). Blend modes change this behaviour. They are set on the `@layers` directive — for every function, or per function:

```layer
@layers [core, cache, data] blend: fallback                    # every function
@layers [core, data, tax, cache] blend: {fetch: fallback, total: chain}   # per function
```

The function definitions never say how they combine; the stack does. Each mode below has an animation of one
call going through a three-layer stack (generated by `docs/images/blend/generate.mjs`).

### Available Blend Modes

| Mode | Behaviour | Best for |
|---|---|---|
| `override` (default) | Top layer's version wins | Wrapping / decoration patterns |
| `chain` | Result piped bottom → top; first param is the pipeline slot, extra params forwarded as context | Transformations, middleware pipelines |
| `collect` | Every layer's version is called; results returned as a list (top → bottom) | Gathering contributions from all layers |
| `fallback` | Top layer first; if it returns `None`, try the next layer down | Optional caching, feature flags |

### `override` (default)

![Animation: a call to greet is answered by the top layer, friendly; formal and core are shadowed.](docs/images/blend/override.svg)

Current behaviour — no change needed. The topmost layer that defines a function is the one that runs.

```layer
@layers [core, debug]  # Same as @layers [core, debug] blend: override

@layer core {
    fn process(x) = x + 1
}
@layer debug {
    fn process(x) = core.process(x)  # wraps core
}

process(5)  # → debug.process(5) = core.process(5) = 6
```

### `chain`

![Animation: total([10, 20]) runs core (30), then discount (25), then tax (31.25), which is the result.](docs/images/blend/chain.svg)

Each layer that defines the function is called in turn, bottom → top. The output of one layer becomes the input to the next.

```layer
@layers [core, transform] blend: chain

@layer core {
    fn process(x) = x + 1      # bottom layer: 5 → 6
}
@layer transform {
    fn process(x) = x * 2      # top layer:  6 → 12
}

process(5)  # → core.process(5) = 6 → transform.process(6) = 12
```

#### Partial application semantics: the first parameter is the pipeline slot

When a function has **multiple parameters**, `chain` uses **partial application**:

- The **bottom layer** is called with **all original arguments**.
- Each **upper layer** is called with the **piped result as its first argument**, and the **remaining original arguments forwarded unchanged**.

The first parameter is always the "pipeline slot" — the value flowing through the chain. All other parameters are fixed context that every layer in the chain shares.

```layer
@layers [core, clamp, round] blend: chain

@layer core {
    fn scale(value, factor) = value * factor   # scale(3, 10) = 30
}
@layer clamp {
    fn scale(value, factor) = if value > factor * 9 then factor * 9 else value
    #                                 ↑ piped from core              ↑ original factor=10 forwarded
    # scale(30, 10) → 30 > 90? no → 30
}
@layer round {
    fn scale(value, factor) = value - (value - factor) * 0
    # receives (30, 10) — value=30 piped, factor=10 still available
}

scale(3, 10)
# core:  scale(3, 10)  = 30
# clamp: scale(30, 10) = 30   (30 ≤ 90, passes through)
# round: scale(30, 10) = 30
```

This means every layer in the chain can have the **same signature** as the bottom layer. The first parameter changes (it carries the pipeline value); the rest stay the same. Think of it as: the pipeline partially applies the bottom layer, then each upper layer refines the result while still having access to the original call context.

**Rule**: in `chain` mode, the first parameter is always the flowing value. Remaining parameters are read-only context shared by all layers.

Useful for **transformation pipelines** where each layer applies a step and may need the original call context.

### `collect`

![Animation: notify("login") runs console, audit and core, top first, and returns the list of their results.](docs/images/blend/collect.svg)

Every layer that defines the function is called with the same arguments. Results are returned as a list, ordered top → bottom.

```layer
@layers [core, extra] blend: collect

@layer core  { fn tag(x) = "core"  }
@layer extra { fn tag(x) = "extra" }

tag("anything")  # → ["extra", "core"]
```

Useful when multiple layers should all **contribute** to a result — event handlers, validators, collectors.

### `fallback`

![Animation: fetch tries memory (None), then disk (Some(42)), which wins; core is never called.](docs/images/blend/fallback.svg)

Layers are tried top → bottom. The first result that is not `data.None()` is returned. Requires the `data` layer for `Some`/`None`.

```layer
@layers [core, data, cache] blend: fallback

@layer cache {
    fn fetch(key) = data.None()          # cache miss
}
@layer core {
    fn fetch(key) = data.Some("from_db") # database hit
}

fetch("mykey")  # → cache returns None → falls back to core → Some("from_db")
```

When the cache has a value:

```layer
@layer cache {
    fn fetch(key) = data.Some("from_cache")  # cache hit
}

fetch("mykey")  # → Some("from_cache") — core is never called
```

**Error behaviour**: if a layer fails at runtime, it is skipped and the next layer down is tried — and a
`[WARN] fallback: <layer>.<name> failed, trying the next layer: <error>` line is logged, so a bug in a cache
layer is visible instead of silently looking like a cache miss. If all layers return `None`, `None` is returned. If all layers error, the last error is returned. A layer that succeeds with `None` always takes precedence over a layer that errored.

Useful for **layered caching**, **feature flags**, or any **try-first pattern**.

### Per-function blend modes

A map gives each function its own mode. Functions not listed use the default, which is `override` unless the
map has a `_` entry:

```layer
@layers [core, data, tax, cache] blend: {fetch: fallback, total: chain}
# fetch: fallback, total: chain, every other function: override

@layers [core, loud] blend: {_: collect, greet: override}
# greet: override, every other function: collect
```

`blend: chain` is shorthand for `blend: {_: chain}`. A name may appear once. A name that no layer defines —
active or hidden — is a check error, since it is almost certainly a typo:

```
check error at 1:24: blend mode given for 'fecth', but no layer defines a function with that name
```

See `examples/blend_per_function.layer`. In the visual editor, the "Who answers each call?" panel shows a mode
selector next to every function defined in more than one layer.

### Blend modes and recursion

`override` keeps **open recursion**: an unqualified recursive call re-enters the top of the stack, which is what
lets a wrapping layer observe every step (see [Recursion Across Layers](#recursion-across-layers-open-recursion)).

The **combining modes** (`chain`, `collect`, `fallback`) apply **once per outermost call**: while a combined
call to `f` is running, an unqualified call to `f` from a layer that defines `f` goes to that layer's own
definition. Recursion inside a participating layer therefore stays inside it, and the combination happens
around it exactly once:

```layer
@layers [core, scale] blend: chain

@layer core {
    fn f(n) = if n == 0 then 0 else 1 + f(n - 1)   # recursion stays in core
}
@layer scale {
    fn f(x) = x * 10
}

f(2)   # → core.f(2) = 2, then scale.f(2) = 20
```

Any other call starts a fresh combination — for example a core helper `fn twice(n) = [f(n), f(n + 1)]` called
from the main expression gives `[20, 30]`. (Before this rule, the chain was re-applied at every recursion
level and `f(2)` was 110.)

### Blend Mode and Explicit Layer Access

Blend modes only affect calls that go through normal layer resolution. Explicit layer access (e.g., `core.factorial`) always bypasses blend mode and calls that specific layer directly.

```layer
@layers [core, transform] blend: chain

process(5)         # blend mode applies → 12
core.process(5)    # blend mode bypassed → 6
```

### Validation

Unknown blend modes and repeated names are caught at **parse time**; per-function entries for functions no
layer defines are caught by the static checks:

```layer
@layers [core] blend: bogus
# Error: unknown blend mode 'bogus': must be override, chain, collect, or fallback
```

## Layer Introspection

**Status**: ✅ **Implemented**

Introspection expressions let you query the live layer stack at runtime. They are first-class expressions — they return values and work anywhere an expression is valid: top-level, inside `let` bindings, inside function bodies.

### `@which name`

Returns the name of the **topmost layer** that currently provides `name`. This is the layer that would actually run if you called `name(...)`.

```layer
@layers [core, debug]
@layer core  { fn factorial(n) = n }
@layer debug { fn factorial(n) = n }

@which factorial   # → "debug"
```

If the name is not defined in any layer, a runtime error is raised.

### `@inspect layer`

Returns a sorted list of all names defined in the named layer (both user-defined functions and built-ins registered there).

```layer
@layers [core]
@layer core {
    fn add(x, y) = x + y
    fn sub(x, y) = x - y
}

@inspect core   # → ["add", "and", "concat", "drop", ..., "sub", ...]
```

If the layer does not exist, a runtime error is raised.

### `@diff layerA layerB`

Returns a record describing what `layerB` contributes relative to `layerA`:

- `added` — names defined in B but **not** in A
- `overridden` — names defined in **both** A and B

```layer
@layers [core, debug]
@layer core  { fn factorial(n) = n }
@layer debug { fn factorial(n) = n
               fn trace(f) = f }

@diff core debug
# → {added: ["trace"], overridden: ["factorial"]}
```

If either layer does not exist, a runtime error is raised. The direction is always A → B ("what does B change on top of A?").

### Using introspection as expressions

Because these are expressions, they compose naturally with the rest of the language:

```layer
let owner = @which factorial in
str_concat("factorial is provided by: ", owner)

let core_names = @inspect core in
length(core_names)

let changes = @diff core debug in
length(changes.overridden)
```

### Error handling

| Situation | Behaviour |
|---|---|
| `@which` on undefined name | Runtime error |
| `@inspect` on unknown layer | Runtime error |
| `@diff` with unknown layer | Runtime error |
| Unknown op (e.g. `@frobnicate`) | Parse error |

## Layer Purity System

**Status**: ✅ **Implemented** (runtime enforcement)

Layer provides a **purity enforcement system** that ensures pure layers cannot call impure functions, preventing accidental side effects in business logic.

**Implementation notes** (how the current runtime enforcement works):

- Enforcement happens **at runtime, when a name is resolved** from inside a
  pure layer's function. (A future static checker can reuse the same rules.)
- Custom layers are **pure by default**; opt into effects with
  `@layer<impure> name { ... }`.
- `core` is always pure; `ui`, `data`, and `debug` are always impure.
  Annotating them otherwise is an error.
- **Pure exceptions**: the data layer's value helpers — `Some`, `None`,
  `is_some`, `is_none`, `unwrap`, `map_option`, `flatmap_option`,
  `parse_json`, `to_json` — are callable from pure layers. They construct or
  transform values and perform no I/O.
- **Qualified access** (`data.write_file(...)`) from a pure layer to an
  impure function is always an error.
- **Unqualified names** follow the open-recursion rule: a call like `fib(n)`
  from a pure layer is legal as long as *some* pure layer defines the name,
  even if a higher impure layer intercepts it — the interception is the
  outer program's choice, not an effect requested by the pure code. A name
  defined **only** in impure layers (like `log`) is an explicit effect and
  is rejected.
- Top-level code (the main expression) runs outside any layer and is
  unrestricted.

### Philosophy

The purity system enforces the principle: **"Effects should be explicit and isolated."**

- **Pure layers** contain only pure functional code (no I/O, no mutations, no side effects)
- **Impure layers** can perform effects (file I/O, logging, UI rendering, database access)
- **The compiler prevents** pure layers from calling impure functions

This gives you **compile-time guarantees** that your core business logic is pure.

### Purity Syntax

Layers are marked with **purity annotations**:

```layer
@layer name { ... }               # Pure by default
@layer<pure> name { ... }         # Explicitly pure
@layer<impure> name { ... }       # Explicitly impure
@layer<ui> name { ... }           # Built-in impure (UI effects)
@layer<data> name { ... }         # Built-in impure (I/O effects)
@layer<debug> name { ... }        # Built-in impure (logging effects)
```

**Default behavior**:
- Custom layers are **pure by default** (safest option)
- Built-in layers (`ui`, `data`, `debug`) are **always impure**
- Core layer is **always pure**

### Purity Rules

The compiler enforces these rules:

#### Rule 1: Pure Can Only Call Pure

```layer
@layer<pure> core {
  fn calculate(x, y) = x + y  # ✅ OK - pure arithmetic
}

@layer<pure> validation {
  fn safe_divide(x, y) =
    if y == 0 then
      core.calculate(x, 1)  # ✅ OK - pure calling pure
    else
      x / y
}

@layer<impure> logging {
  fn traced_divide(x, y) =
    let result = validation.safe_divide(x, y) in
    debug.log("Result: {result}")  # ✅ OK - impure can call anything
    result
}

@layer<pure> bad_layer {
  fn broken(x) =
    debug.log("Computing...")  # ❌ COMPILE ERROR!
    # Error: Pure layer 'bad_layer' cannot call impure function 'debug.log'
    # debug.log is in the 'debug' layer which is marked <debug> (impure)
    x * 2
}
```

#### Rule 2: Impure Can Call Anything

```layer
@layer<impure> cache {
  fn cached_compute(key, compute_fn) =
    let cached = data.get(key) in  # ✅ OK - impure calling impure
    match cached with
    | data.Some(value) -> to_float(value)
    | data.None() ->
        let result = compute_fn() in  # ✅ OK - impure calling pure
        data.set(key, to_string(result))
        result
}
```

#### Rule 3: Built-in Layers Have Fixed Purity

Built-in layers (`core`, `ui`, `data`, `debug`) have **predefined purity** and their functions are **implicitly available** - you don't need to define them, they're part of the language runtime.

```layer
# These are ALWAYS impure (cannot be changed)
@layer<ui> ui { ... }       # UI effects (view, text, button, input, container)
@layer<data> data { ... }   # I/O effects (read_file, write_file, read_json, etc.)
@layer<debug> debug { ... } # Logging effects (log, trace, benchmark, etc.)

# Core is ALWAYS pure (cannot be changed)
@layer core { ... }  # Pure functional primitives (map, filter, +, -, etc.)
```

**Important**: You don't write `@layer<data> data { fn read_file(...) = ... }` yourself - these functions are **built into the language**. When you call `data.read_file()`, you're calling the runtime's implementation, which is implicitly part of the `data` layer.

```layer
@layers [core, data, debug]

# You can use built-in functions directly - no need to define them!
let content = data.read_file("input.txt") in
debug.log("File content: {content}")
```

The built-in layers are **always available** once enabled in `@layers [...]`. You can override or wrap their functions in custom layers, but the base implementation is provided by the runtime.

### Complete Example: Pure vs Impure

```layer
@layers [core, validation, cache, logging, ui]

# ✅ Core is always pure
@layer core {
  fn factorial(n) =
    match n with
    | 0 -> 1
    | n -> n * factorial(n - 1)
}

# ✅ Validation is pure (wraps pure with pure logic)
@layer validation {
  fn factorial(n) =
    if n < 0 then
      -1  # Error indicator
    else if n > 20 then
      -1  # Overflow protection
    else
      core.factorial(n)  # ✅ OK - pure calling pure
}

# ✅ Cache is explicitly impure (needs localStorage)
@layer<impure> cache {
  fn factorial(n) =
    let key = "factorial_{n}" in
    let cached = data.get(key) in  # ✅ OK - impure calling impure (data layer)
    match cached with
    | data.Some(value) -> to_float(value)
    | data.None() ->
        let result = validation.factorial(n) in  # ✅ OK - impure calling pure
        data.set(key, to_string(result))
        result
}

# ✅ Logging is explicitly impure (needs debug.log)
@layer<impure> logging {
  fn factorial(n) =
    debug.log("Computing factorial({n})")  # ✅ OK - impure calling impure
    let result = cache.factorial(n) in
    debug.log("Result: {result}")
    result
}

# ✅ UI constructors only build values, so any layer may call them
@layer ui {
  fn page(model) = view({
    title: "Factorial Calculator",
    children: [
      input({name: "n", type: "number", value: model.n, on_input: "set_n"}),
      text("{model.n}! = {factorial(model.n)}")
    ]
  })
}
```

### What Pure Layers CANNOT Do

```layer
@layer<pure> business_logic {
  fn process_order(order) =
    # ❌ COMPILE ERROR: Cannot call impure functions

    debug.log("Processing order")
    # Error: Pure layer 'business_logic' cannot call 'debug.log' from impure layer 'debug'

    data.write_json("orders.json", order)
    # Error: Pure layer 'business_logic' cannot call 'data.write_json' from impure layer 'data'

    # ✅ OK - Pure operations only
    let total = order.items.reduce(fn(sum, item) = sum + item.price, 0) in
    if total > 1000 then
      {...order, discount: 0.1}
    else
      order
}
```

### What Impure Layers CAN Do

```layer
@layer<impure> order_processor {
  fn process_order(order) =
    # ✅ OK - Can call pure layers
    let validated = business_logic.validate_order(order) in

    # ✅ OK - Can call impure layers
    debug.log("Processing order {order.id}")
    data.write_json("orders/{order.id}.json", validated)

    # ✅ OK - Can perform effects
    validated
}
```

### Purity Checking Algorithm

When you call a function, the compiler:

1. **Identifies the function's layer**
   ```layer
   debug.log("test")  # Function: log, Layer: debug
   ```

2. **Checks the layer's purity**
   ```layer
   @layer<debug> debug { ... }  # Impure (built-in)
   ```

3. **Identifies the calling layer**
   ```layer
   @layer business_logic {
     fn my_function() = debug.log("test")  # Caller: business_logic
   }
   ```

4. **Enforces the rule**: Pure cannot call impure
   ```
   ❌ ERROR: Pure layer 'business_logic' cannot call impure function 'debug.log'
   ```

### Error Messages

```layer
@layer core {
  fn bad_example() = data.write_file("log.txt", "test")
}

# Compiler output:
# Error: Purity violation in layer 'core'
#   --> myprogram.layer:3:22
#    |
#  3 |   fn bad_example() = data.write_file("log.txt", "test")
#    |                      ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
#    |                      Pure layer 'core' cannot call impure function 'data.write_file'
#    |
#    = note: 'data.write_file' is in layer 'data' which is marked <data> (impure)
#    = note: Layer 'core' is pure by default
#    = help: Either mark layer 'core' as <impure> or move this call to an impure layer
```

### Benefits

**Compile-time Safety**:
```layer
@layer core {
  fn calculate(x) =
    let result = x * 2 in
    data.write_file("log.txt", to_string(result))  # ❌ Caught at compile time!
    result
}
```

**Clear Separation**:
```layer
# Pure layers = testable, predictable, reusable
@layer core { ... }
@layer validation { ... }

# Impure layers = effects isolated at edges
@layer<impure> persistence { ... }
@layer<impure> notifications { ... }
```

**Self-Documenting**:
```layer
@layer<impure> api_client {
  # Name says "impure" - you know it has effects
  fn fetch_user(id) = ...
}

@layer business {
  # Pure by default - you know it's safe
  fn calculate_discount(user) = ...
}
```

**Refactoring Confidence**:
```layer
# Moving a function to a pure layer?
# Compiler ensures you didn't accidentally bring side effects with it!

@layer utils {
  fn helper(x) = x * 2  # ✅ Safe - no hidden effects
}
```

### Common Patterns

#### Pattern 1: Pure Core, Impure Edges

```layer
@layers [core, persistence, ui]

@layer core {
  fn calculate_total(items) =
    items.reduce(fn(sum, item) = sum + item.price, 0)
}

@layer<impure> persistence {
  fn save_order(order) =
    let total = core.calculate_total(order.items) in
    data.write_json("orders/{order.id}.json", {...order, total: total})
}

@layer ui {
  # The button sends a message; the app's update (in an impure layer) saves the order.
  fn checkout_button(order) =
    button({
      label: "Checkout ${core.calculate_total(order.items)}",
      on_click: {checkout: order.id}
    })
}
```

#### Pattern 2: Layered Validation (All Pure)

```layer
@layers [core, syntax_validation, business_validation, ui]

@layer core {
  fn parse_email(email) = ...  # Pure parsing
}

@layer syntax_validation {
  fn validate_email(email) =
    let parsed = core.parse_email(email) in
    if parsed == None then "Invalid format"
    else email
}

@layer business_validation {
  fn validate_email(email) =
    let syntax_check = syntax_validation.validate_email(email) in
    if syntax_check == email then
      if !contains(email, "@company.com") then
        "Must be company email"
      else
        email
    else
      syntax_check
}
```

#### Pattern 3: Caching Wrapper (Pure Core, Impure Cache)

```layer
@layers [core, cache]

@layer core {
  fn expensive_computation(n) =
    # Pure but slow
    range(0, n).reduce(fn(sum, x) = sum + x * x, 0)
}

@layer<impure> cache {
  fn expensive_computation(n) =
    let key = "compute_{n}" in
    let cached = data.get(key) in  # Impure - localStorage access
    match cached with
    | data.Some(value) -> to_float(value)
    | data.None() ->
        let result = core.expensive_computation(n) in  # Call pure
        data.set(key, to_string(result))  # Impure - localStorage write
        result
}
```

### Advanced: Purity Polymorphism (Future)

**Future feature**: Functions that work in both pure and impure contexts:

```layer
# Hypothetical syntax
fn process<P: Purity>(x) =
  match P with
  | Pure -> core.calculate(x)
  | Impure -> debug.log("Processing {x}"); core.calculate(x)

@layer business {
  fn use_it() = process<Pure>(5)  # ✅ OK - pure version
}

@layer<impure> debug_business {
  fn use_it() = process<Impure>(5)  # ✅ OK - impure version
}
```

### Limitations and Edge Cases

#### Limitation 1: Higher-Order Functions

Higher-order functions can accept functions as arguments, which raises the question: what if a pure layer's function receives an impure function as an argument?

```layer
@layer utils {
  fn apply_twice(fn, x) = fn(fn(x))
}

@layer pure_business {
  fn compute(n) =
    # Passes a pure function - no problem
    apply_twice(fn(x) = x * 2, n)  # ✅ OK
}

@layer<impure> logging_business {
  fn compute(n) =
    # Tries to pass an impure function to a pure layer function
    apply_twice(fn(x) = { debug.log(x); x * 2 }, n)  # ❌ ERROR!
    # Error: Cannot pass impure function to pure layer 'utils'
}
```

**Solution: Context-Based Purity Inference**

The purity of a higher-order function call is determined by:
1. The **layer where it's defined** (pure or impure)
2. The **purity of function arguments** passed to it

**Rule**: A pure layer function **cannot accept impure function arguments**, even when called from an impure context.

```layer
# This works - pure layer, pure arguments
@layer utils {
  fn transform(fn, list) = map(fn, list)
}

@layer business {
  fn double_all(data) =
    transform(fn(x) = x * 2, data)  # ✅ Pure fn to pure layer
}

# This fails - pure layer, impure argument
@layer<impure> logging {
  fn log_and_double(data) =
    transform(fn(x) = { debug.log(x); x * 2 }, data)  # ❌ ERROR
    # Cannot pass impure function to utils.transform (pure layer)
}
```

**Alternative: Make the higher-order function impure**

If you need to accept impure functions, define the higher-order function in an impure layer:

```layer
@layer<impure> utils_impure {
  fn transform(fn, list) = map(fn, list)  # Now accepts any function
}

@layer<impure> logging {
  fn log_and_double(data) =
    utils_impure.transform(fn(x) = { debug.log(x); x * 2 }, data)  # ✅ OK
    # Impure layer can accept impure functions
}
```

**Key insight**: The purity of higher-order functions is **statically checkable** at the call site by inspecting:
- The layer's purity (where the HOF is defined)
- The function arguments' purity (whether they call impure operations)

No additional syntax needed - the compiler infers purity from context!

### Implementation Notes

**Compiler Changes Required**:
1. Parse purity annotations (`<pure>`, `<impure>`, `<ui>`, etc.)
2. Track purity for each layer
3. During function call resolution, check caller purity vs callee purity
4. Emit error if pure calls impure
5. Allow impure to call anything

**Type System Integration**:
```layer
# Effect types (future)
fn read_file : String -> IO<Option<String>>
fn calculate : Int -> Int  # No effect = pure

# Purity in function signatures
fn process : <impure> (Int) -> Int
fn validate : <pure> (String) -> Bool
```

### Summary

**Purity enforcement gives you**:
- ✅ Compile-time guarantee that pure layers have no side effects
- ✅ Clear separation between logic (pure) and effects (impure)
- ✅ Self-documenting code (purity visible in layer declarations)
- ✅ Refactoring safety (can't accidentally introduce effects)
- ✅ Testing benefits (pure layers easy to test)

**Syntax**:
```layer
@layer name { ... }              # Pure (default)
@layer<impure> name { ... }      # Explicitly impure
@layer<ui|data|debug> name { ... }  # Built-in impure layers
```

**Rules**:
- Pure can only call pure
- Impure can call anything
- Built-in layers (ui, data, debug) are always impure
- Core is always pure

**Status**: 🚧 Planned for future release

## Type System

**Status**: 🚧 Planned for future release

Layer uses a Hindley-Milner type system with type inference:

```layer
# Type annotations (optional, inferred if omitted)
fn map : (a -> b) -> [a] -> [b]
fn map(f, list) =
  match list with
  | [] -> []
  | [head, ...tail] -> [f(head), ...map(f, tail)]

# Layer-aware types
@layer ui {
  type View = {
    text: String,
    children: [View]
  }
}
```

## Standard Library (Core Layer)

### List Operations
- `map`, `filter`, `reduce`, `fold` - the function given to `filter` must return a boolean
- `head`, `tail`, `length`
- `concat`, `zip`, `take`, `drop`
- `range(n)`, `range(from, to)` - whole numbers, the end excluded
- `flatten(list)` - every level of nesting removed
- `nth(list, index)` (from 0), `reverse(list)`, `sort(list)` (numbers or strings)

### Arithmetic
- `+`, `-`, `*`, `/`, `%`, `^`
- Two integers give an integer when the result is one that fits in 64 bits, else a float: `6 / 3` is `2`, `7 / 2` is
  `3.5`, `1 / 0` is `+Inf`. `to_int` fails on a number that is out of range.
- Integers are computed exactly, up to 64 bits: `9007199254740993 + 0` is `9007199254740993`, a number that a float
  can't hold.

### Comparison
- `==`, `!=`, `<`, `>`, `<=`, `>=`
- Two lists are equal when they have the same items in the same order, two records when they have the same fields with
  equal values: `[1, 2] == [1, 2]` and `{a: 1, b: 2} == {b: 2, a: 1}` are `true`. Values of different types are not
  equal, except an integer and a float: `1 == 1.0` is `true`.
- Two integers are compared exactly. With a float, a difference below 1e-9 doesn't count: `0.1 + 0.2 == 0.3` is `true`.
- A function written in Layer is only equal to itself; a built-in one is equal to nothing.
- Patterns and `assert_equal` compare in the same way.

### Logic
- `and`, `or`, `not`
- `and` and `or` evaluate their right side only when the left one doesn't decide the result:
  `s.shape == "circle" and s.size < 20` is `false` for a shape without a `size`. Both sides must be booleans.

### Numbers
- `sin(x)`, `cos(x)` (radians), `sqrt(x)`, `abs(x)`, `min(a, b)`, `max(a, b)`
- `floor(x)`, `round(x)` - to a whole number
- `random(seed, ...)` - a number from 0 up to 1 that only depends on its seeds, so it is pure: `random(i)` scatters
  things, `random(i, floor(t * 8))` also changes with time

### String Operations
- `concat`, `split`, `join`
- `length`, `substring`

## UI Layer

The UI layer builds declarative user interfaces. Components are plain values describing the interface; the
**runtime** (the visual editor) renders them as live Material UI widgets and turns user actions into
**messages**. Interactive programs are **apps** in the model / update / view style.

### Purity: building UI is pure

The component constructors (`view`, `text`, `button`, `input`, `xy_pad`, `container`, `row`, `column`, `render`, `app`)
only build values, so they are **pure** — pure layers (`core`, custom layers) may call them. Rendering and
handling events are effects, and they belong to the runtime, outside Layer. The `ui` layer itself is still
impure: code written *in* it may call effects such as `log`.

```layer
@layers [core, ui, panels]

@layer panels {                       # a pure custom layer
  fn card(title, body) = view({title: title, children: [text(body)]})
}

card("Hello", "built in a pure layer")
```

### Components

| Constructor | Props | Notes |
|---|---|---|
| `view({title, children})` | `title`, `children` (list or one component) | A titled panel |
| `text("…")` / `text({content})` | `content` | Any value is shown with its display form |
| `button({label, on_click})` | `label`, `on_click` (a message) | Disabled when there is no app to receive the message |
| `input({…})` | `name`, `value`, `type`, `label`, `placeholder`, `width`, `on_input` (a string tag) | `type: "number"` sends numbers |
| `xy_pad({…})` | `x`, `y` (numbers), `on_change` (a string tag), `label`, `x_label`, `y_label`, `x_range`, `y_range` (`[low, high]`, default `[0, 1]`), `step` or `x_step` / `y_step` (default: about a hundredth of the range) | A point dragged over two ranges: two numbers set at once |
| `row([…])`, `column([…])` | children | Horizontal / vertical layout |
| `container(layout, [...])` | `"horizontal"` or `"vertical"` | General form of row/column |
| `render(component)` | | The component as XML text |
| `app({init, update, view})` | | An interactive app — see below |

A main expression that returns a component (or `render(...)` of one) is shown as a **static** UI.

### Pictures (prototype)

`scene({shapes: [...]})` returns a picture. The editor draws it, and runs the program again for every frame with the
time in seconds as the variable **`t`** (on the command line: `-D t=1.5`, which prints a summary).

```layer
@layers [core, ui, dots, mirror if t > 2] blend: {effect: chain}

@layer core { fn effect(shapes, t) = shapes }

@layer dots {
  fn dots(t) = map(λ(i) -> circle({x: i * 20, y: 80 * sin(i / 3 + t), size: 6, hue: i * 18, sat: 90, light: 60}), range(20))
}

@layer mirror { fn effect(shapes, t) = concat(shapes, map(λ(s) -> {s | x: 0 - s.x}, shapes)) }

scene({shapes: effect(dots(t), t)})
```

- **Shapes are records**, built by `circle({size})` (the radius), `rect({width, height})`, `line({dx, dy, thickness})`
  and `label({text, size})`. All have `x`, `y`, `hue` (0-360), `sat`, `light` (0-100), `alpha` (0-1), `rotate`
  (radians), `scale` and `glow`. Every field is optional and the constructor fills in the others, so `{s | glow: 20}`
  works on any shape.
- `(0, 0)` is the centre of the scene and `y` grows downwards. `x`, `y` is a shape's centre (a line's start).
- `scene` also takes `width`, `height` (800 × 450), `duration` (30 seconds, then `t` starts again) and `background`
  (`{hue, sat, light}`). Shapes are drawn in order, the last one on top; lists in `shapes` may be nested.
- Conditions of `@layers` can read `t`: a layer is then on for part of the time.
- **Data from outside.** An app that shows a picture can give it data (see "A picture in another app" in
  `visual-editor/README.md`). The picture declares what it takes as functions without parameters that return samples,
  `fn lines() = [{start: 0, end: 3, text: "…"}]`; the app's data is a layer on top that replaces them.

### Interactive apps

```layer
@layers [core, ui]

@layer core {
  fn init() = {count: 0, step: 1}

  fn update(msg, model) =
    match msg with
    | "inc"     -> {model | count: model.count + model.step}
    | "reset"   -> {model | count: 0}
    | {step: s} -> {model | step: s}
}

@layer ui {
  fn page(model) = view({
    title: "Counter",
    children: [
      text("Count: {model.count}"),
      row([button({label: "+", on_click: "inc"}), button({label: "Reset", on_click: "reset"})]),
      input({label: "Step", type: "number", value: model.step, on_input: "step"})
    ]
  })
}

app({init: init(), update: update, view: page})
```

`app({init, update, view})` describes an app:

- `init` is the **initial model** — plain data (records, lists, strings, numbers, booleans).
- `update(msg, model)` returns the next model for a message.
- `view(model)` returns a component (or a list of components, shown as a column).

The runtime starts from `init`, shows `view(model)`, and for every message sets
`model = update(msg, model)` and shows the view again. The model never changes anywhere else.

**Messages are plain data.** A button's `on_click` is the message it sends — any plain value: `"inc"`,
`{toggle: 3}`, `["move", 1, 2]`. An input's `on_input` is a string tag; typing sends `{tag: text}` (with a
number for `type: "number"`). An `xy_pad`'s `on_change` is a string tag too: dragging sends
`{tag: {x: …, y: …}}`, both values snapped to the steps and kept in the ranges. `update` usually dispatches
with `match`, using string and record patterns.
Functions are not messages: `button({on_click: λ(x) -> x})` is an error, and so is a model that contains a
function. (Earlier versions used `onclick` code strings and `target`; both are now errors that explain the
replacement.)

**Don't name your view function `view`** — that is the panel constructor. `page` is a good name.

**An `xy_pad` shows the model, not the pointer.** Its point is at `x` and `y`, the values the view passed
from the model, so whatever `update` does with a position (clamp it, keep the sides of a square equal) is
what you see. In the editor, a drag sends positions as the point moves and is one entry in the history;
when the program is slow, positions in between are skipped, never the last one. See
`examples/app_rectangle.layer`.

### Running apps

In the **visual editor**, running a program whose main expression is `app(...)` shows the live app with an
inspector: the current model, and every message so far. Clicking a message goes back to the state after it
(time travel); new messages continue from there. Running again — or toggling, reordering or re-blending a
layer — re-renders the app with the new code **and keeps its model**; **Restart** starts again from `init`.

From the **command line**, `--send` drives an app with messages written as Layer expressions and prints the
final model and view:

```
$ layer run --send '"inc"' --send '{step: 5}' --send '"inc"' counter.layer
model: {count: 6, step: 5}
<view title="Counter"> …
```

Each event re-runs the program (load + main expression) with the previous model — no state is kept between
events except the model, which is why it must be plain data. Keep the main expression to `app(...)`.

### Layers and apps

Apps are ordinary functions on a layer stack, so layers add behaviour to an app without touching it:

```layer
@layer debug {                     # log every message — hide the layer and logging stops
  fn update(msg, model) =
    let next = core.update(msg, model) in
    let _ = log("{msg} → {next}") in
      next
}

@layer<impure> persist {           # restore the model at start, save it after every message
  fn init() = data.unwrap(data.get("model"), core.init())
  fn update(msg, model) =
    let next = core.update(msg, model) in
    let _ = data.set("model", next) in
      next
}
```

With `blend: {page: collect}`, every layer that defines `page` contributes a panel (top of the stack first).
See `examples/app_counter.layer`, `examples/app_todo.layer`, and `examples/calculator.layer`.

### Limitations

1. Models and messages must be plain data.
2. Each message re-evaluates the whole program; this is fast for editor-sized programs, not for heavy work.
3. Styling is limited to Material UI defaults.
4. The browser's `data` layer storage lasts for the page session (it is not written to disk).

## Debug Layer

The debug layer adds introspection and logging:

```layer
@layer debug {
  # Wrap any function with logging
  fn trace(name, fn) =
    λ(...args) -> {
      log("{name} called with {args}")
      let result = fn(...args) in {
        log("{name} returned {result}")
        result
      }
    }

  # Inspect value and structure
  fn inspect(value) = ...

  # Breakpoint
  fn breakpoint(message) = ...
}
```

## Data Layer

The data layer provides file I/O, JSON operations, and localStorage functionality using the Option pattern for error handling:

### Option Pattern

The data layer uses an Option type to handle errors functionally:

```layer
# Option type (Some/None)
data.Some(value)    # Successful result
data.None()         # Error or absence of value

# Helper functions
data.is_some(option)           # Check if Some
data.is_none(option)           # Check if None
data.unwrap(option, default)   # Extract value or return default
data.map_option(fn, option)    # Map function over Option
```

### File Operations

```layer
@layer data {
  # Read a file (returns Some(content) or None)
  data.read_file(path)

  # Write to a file (returns Some(content) or None)
  data.write_file(path, content)

  # Check if file exists (returns boolean)
  data.exists(path)

  # Delete a file (returns Some(path) or None)
  data.delete(path)

  # List files in directory (returns Some([files]) or None)
  data.list_files(directory)
}
```

### JSON Operations

```layer
@layer data {
  # Read and parse JSON file
  data.read_json(path)           # Returns Some(data) or None

  # Write data to JSON file
  data.write_json(path, data)    # Returns Some(data) or None

  # Parse JSON string
  data.parse_json(json_string)   # Returns Some(data) or None

  # Convert to JSON string
  data.to_json(data)             # Returns Some(string) or None
}
```

### localStorage Operations

```layer
@layer data {
  # Get value from localStorage
  data.get(key)           # Returns Some(value) or None

  # Set value in localStorage
  data.set(key, value)    # Returns Some(value)

  # Delete key from localStorage
  data.delete_key(key)    # Returns Some(key) or None

  # Get all keys
  data.keys()             # Returns [keys]

  # Clear all storage
  data.clear()            # Returns None
}
```

### Example Usage

```layer
@layers [core, data, debug]

# File I/O with error handling
let file_content = data.read_file("input.txt") in
let result = data.unwrap(file_content, "File not found") in
debug.log(result)

# JSON processing
let users = data.read_json("users.json") in
let processed = data.map_option(
  fn(user_list) -> filter(fn(u) -> u.age >= 18, user_list),
  users
) in
data.write_json("adults.json", data.unwrap(processed, []))

# localStorage
let _ = data.set("username", "alice") in
let username = data.get("username") in
debug.log(data.unwrap(username, "No user"))
```

## Execution Model

1. Parse Layer source file (one main expression at most; trailing tokens are an error)
2. Evaluate `if <expr>` conditions in `@layers`; exclude disabled layers
3. Build layer stack from the remaining enabled layers (core always at bottom). Without `@layers`, every layer declared in
   the file is enabled, in the order of the file; a declared `debug`, `ui` or `data` has its built-in functions
4. Evaluate each enabled layer's definitions in order
5. **Static checks** over every function body and the main expression, before anything runs:
   undefined names, references to unknown or inactive layers (`audit.f` when `audit` is hidden), missing
   members (`core.fibb`), a function defined twice in the same layer, and purity violations — including in branches that would never execute. All
   problems are reported together, each with a line and column.
6. Execute main expression with composed layer context

### Runtime errors

Runtime errors carry the line and column of the failing expression and the chain of Layer functions that were
running, innermost first, with recursion compressed:

```
runtime error at 4:31: operator + needs two numbers or two strings, got integer and string
  in (core.factorial ← debug.factorial) ×6
```

Recursion deeper than 100,000 calls (20,000 in the browser) stops with
`maximum call depth exceeded` instead of crashing the interpreter.

## File Format

Layer source files use `.layer` extension:

```
myprogram.layer
```

## Future Considerations

- Module system for organizing large programs
- Effect system for managing side effects
- Dependent types
- ~~Layer introspection~~ ✅ implemented — see [Layer Introspection](#layer-introspection)
- ~~Conditional layer activation~~ ✅ implemented — see [Conditional Layer Activation](#conditional-layer-activation)
- Flatten operation — merge a layer stack into a single resolved layer
- ~~Layer purity enforcement~~ ✅ implemented, statically and at runtime — see [Layer Purity System](#layer-purity-system)
- ~~Per-function blend modes~~ ✅ implemented — see [Per-function blend modes](#per-function-blend-modes)
- ~~A defined interaction between blend modes and recursion~~ ✅ combining modes apply once per outer call —
  see [Blend modes and recursion](#blend-modes-and-recursion)
- Hot reloading of individual layers
- Layer versioning and compatibility
- ~~Visual layer diff view in the editor~~ ✅ implemented
