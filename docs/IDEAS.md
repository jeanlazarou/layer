# Layer Language — Ideas & Future Directions

## 1. Layer Blend Modes

The current layer model only supports "override" (top layer wins / first match). The Photoshop metaphor suggests many more blend strategies:

| Blend Mode | Meaning | Example Use |
|---|---|---|
| `override` (current) | Top layer replaces bottom | debug wraps core.fibonacci |
| `chain` | All layers pipe into each other | Each layer transforms the value |
| `collect` | All layers contribute, results merged | Multiple `log` handlers all fire |
| `fallback` | Try layers top→bottom, use first success | Try cache layer, fallback to data layer |
| `vote` | All layers compute, majority wins | Validation across layers |

Syntax ideas:
```layer
# Global blend mode for the stack
@layers [core, cache, data] blend: fallback

# Per-function blend mode
@layer cache blend: fallback {
  fn fetch(key) = ...
}
```

This is the most distinctive feature of the language. CLOS method combination is the closest precedent, but
there the combination belongs to the generic function; here it belongs to the stack (see POSITIONING.md).

---

## 2. Layer Visibility and Conditional Activation

Photoshop lets you toggle layer visibility. Equivalent in Layer:

```layer
# Conditional layer — only active in certain environments
@layers [core, debug if env == "development", data]

# Runtime layer composition
let result = with_layers([core, debug]) do
  fibonacci(10)
```

Makes layers dynamic rather than static declarations — compose different layer stacks for testing vs. production.

---

## 3. Layer Introspection

Language-level visibility into what each layer contributes:

```layer
@which factorial        # → "debug" (wrapping "core")
@inspect debug          # → {factorial, fibonacci, log}
@diff core debug        # → {added: [], overridden: [factorial, fibonacci]}
```

Useful for education, debugging, and understanding composed programs. The visual editor could display this inline.

---

## 4. Flatten Operation

Photoshop's "flatten layers" equivalent — merge a layer stack into a single resolved layer:

```layer
@flatten [core, debug] as traced_core
```

Creates a new merged layer from the composition. Useful for:
- Understanding what the program "resolves to"
- Optimization (eliminate layer lookup overhead at runtime)
- Shipping a "finalized" production version

---

## 5. Guard Clauses in Pattern Matching

Every real program hits this limitation quickly. Guard clauses make patterns conditional:

```layer
fn classify(n) =
  match n with
  | n when n < 0   -> "negative"
  | 0              -> "zero"
  | n when n > 100 -> "large"
  | n              -> "positive"
```

Low-hanging fruit that significantly expands expressiveness.

---

## 6. Record Pattern Matching

Currently lists can be destructured, but not records:

```layer
fn greet(person) =
  match person with
  | {name: n, age: a} when a >= 18 -> str_concat("Hello, ", n)
  | {name: n}                       -> str_concat("Hi kid, ", n)
```

Natural complement to guard clauses.

---

## 7. Layer Effect Types (Purity System)

Mark layers with the effects they introduce, and enforce it at compile time:

```layer
@layer core : pure {
  fn factorial(n) = ...   # must be pure — compiler enforces
}

@layer data : io {
  fn read(path) = ...     # allowed to do I/O
}

@layer debug : io, state {
  fn log(msg) = ...
}
```

Rules:
- A `pure` layer can only call other `pure` layers
- The layer stack tells you exactly what effects the program has
- The visual editor can color-code by effect type (colors already in use!)

This is the biggest theoretical contribution — algebraic effects expressed spatially.

---

## 8. Visual Editor — Layer Diff View

When a layer is selected in the editor panel, highlight what it changes relative to the layer below:

- Green — functions this layer adds
- Yellow — functions this layer overrides
- Blue — functions this layer wraps (calls through to lower layer)

Turns the visual editor into a powerful teaching and debugging tool.

---

## 9. Visual Editor — Direct Manipulation

Controls borrowed from creative tools (patch cords, scrubbable values, dials, pads, pie menus), applied to the
layer stack. Done:

- The **program graph**: layers as rows, functions as columns, references as patch cords, with
  focus/depth/isolate to limit it. It edits the composition too: dragging a cord onto another definition
  rewrites every use in the caller (`f` ↔ `core.f` ↔ `debug.f`), and a **+** socket in an empty cell adds a
  pass-through, `fn f(x) = core.f(x)`, to that layer. Sockets are offered only for names that resolve by
  override: in chain, collect or fallback a pass-through would join the combination and change the result.
- **Scrubbable number literals**: ⌥/Alt + drag in the code; the program re-runs as the number changes.
- **Rotary dial for blend modes**, in the graph's column headers: four detents (override, chain, collect,
  fallback). Turning it previews the rewiring, and the dial shows what the program returns with each mode;
  release applies. The results come from preview runs (`runner.Options.Preview`), which leave no trace.
- **XY pad**: an `xy_pad` component in the ui layer. The view chooses to show one and dragging it sends
  messages, `{tag: {x, y}}`, so `update` decides what changes, as for any input; the view follows live and
  a drag is one history entry. (A pad in the editor's app inspector setting model fields directly would
  skip `update` and leave derived fields stale.)
- **Radial menu on graph nodes**: right-click (or flick, or Shift+F10) for focus, open code, wrap in a
  layer, blend mode, hide the layer, hide its row. Wrapping adds a layer just above the definition with a
  pass-through, impure when the wrapped layer is.
- **Hover preview in the layer stack**: hovering (or focusing) a layer's eye shows the output and the graph
  with that layer toggled before you click, like the live-preview swatches of an image editor: a preview
  run, and for an app its view with the current model, which takes no clicks while previewed.
- **Condition pad**: the editor keeps the conditions of `@layers` (shown and edited on the layer cards) and
  lists the variables they read, its `-D`. Each starts at the first value a condition compares it with. A
  pad over two numeric variables paints where each conditional layer is on (the conditions evaluated over
  a grid, no layer code run); dragging the point sets both and re-runs the program live.

The live previews run the program on every change, on the main thread: see question D below. Scrubbing
stops live runs after a slow one, the dial stops comparing modes after one, and the hover preview doesn't
run after one (it still re-describes the program for the graph). A worker would lift these limits.

---

## Implementation Status

1. ~~**Guard clauses**~~ ✅ implemented
2. ~~**Record pattern matching**~~ ✅ implemented
3. ~~**Layer blend modes**~~ ✅ implemented, per stack and per function
4. ~~**Layer introspection**~~ ✅ implemented (`@which`, `@inspect`, `@diff`)
5. ~~**Conditional layer activation**~~ ✅ implemented (`debug if env == "dev"`; CLI `-D env=dev`). Scoped
   activation (`with_layers(...)`) is not.
6. **Flatten operation** — not started
7. ~~**Effect types on layers**~~ ✅ pure/impure split implemented, checked statically and at runtime
   (`@layer<impure>`). Finer-grained effects (io vs state) are not.
8. ~~**Visual editor diff view**~~ ✅ implemented — diff pills on the selected layer card, plus the
   "who answers each call?" panel
9. ~~**Partial application (`?` holes)**~~ ✅ implemented
10. **Direct manipulation in the editor** — program graph ✅ (experimental, with re-patching and
    pass-through sockets), scrubbable number literals ✅, blend dial ✅, `xy_pad` component ✅, radial
    menu on graph nodes ✅, hover preview in the layer stack ✅, condition variables and their pad ✅

## Open design questions

These are language-design decisions, deliberately left open rather than picked by default.

**A. Per-function blend modes** — ✅ decided and implemented: a map in the directive,
`blend: {fetch: fallback, total: chain}`, with `_` as the default for unlisted names. It keeps the "the
composition decides, not the function" property. The editor sets them per function in the resolution panel.

**B. Blend modes × recursion** — ✅ decided and implemented: combining modes (chain, collect, fallback) apply
once per outermost call; recursion inside a participating layer stays in that layer. `override` keeps open
recursion. `f(2)` in the chain example is now 20 (it was 110).

**C. A UI model** — ✅ decided and implemented: apps with model / update / view (`app({init, update,
view})`), plain-data messages (`on_click`, `on_input`), Elm record update syntax (`{m | count: 1}`), and pure
ui constructors. The old `onclick` strings and `target` were removed. The editor shows the model and message
history (time travel) and keeps the model across code changes. See LANGUAGE_SPEC "Interactive apps".

**D. Off-main-thread execution.** The editor runs programs on the browser's main thread; a long computation
freezes the page. Running the WASM module in a Web Worker would allow a "stop" button.
