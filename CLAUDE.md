# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Layer is an experimental purely functional programming language built around **layer-based composition**:
a program is a stack of layers (core, ui, debug, data, or custom) where higher layers override or wrap
functions of lower ones, like layers in an image editor.

- **Go interpreter** (`layer-go/`): lexer → parser → static checks → tree-walking evaluator. Built natively
  (CLI) and to WebAssembly (editor).
- **Visual editor** (`visual-editor/frontend/`): React + MUI + Monaco, runs the WASM interpreter in the browser.
  The layer stack is the main UI; `ui`-layer results render as live widgets.

## Commands

```bash
cd layer-go
go test ./...                          # everything: interpreter, CLI, examples/, README programs
go test ./pkg/interpreter -run TestX   # one test
go vet ./... && GOOS=js GOARCH=wasm go vet ./cmd/wasm ./pkg/...
gofmt -l .                             # CI fails on unformatted files
go run ./cmd/layer run ../examples/fibonacci.layer     # run a program
go run ./cmd/layer check file.layer                    # load + static checks only
go run ./cmd/layer run -D env=dev file.layer           # seed variables for @layers conditions
go run ./cmd/layer run --send '"inc"' app.layer        # send messages to an app, print model + view
go run ./cmd/layer export app.layer    # app.html: the program as a web page (-o, -D)
./build-wasm.sh                        # then pnpm build:page (below). Writes ../visual-editor/frontend/public/{layer.wasm,wasm_exec.js}
node test_wasm_node.js                 # smoke-test the WASM build (run after build-wasm.sh)

cd visual-editor/frontend              # package manager: pnpm
pnpm dev                               # http://localhost:5173
pnpm typecheck && pnpm lint && pnpm build   # typecheck/lint also cover e2e/
pnpm build:page                        # layer-go/pkg/webpage/page.html, inside `layer export`; --check compares it
pnpm build:player                      # dist-player/: the picture player for other apps (src/player/embed.ts)
pnpm test:e2e                          # Playwright: builds, serves dist/ on :4173, runs e2e/*.spec.ts
E2E_BASE_URL=https://jeanlazarou.github.io/layer/ pnpm test:e2e   # against the deployed site
```

CI (`.github/workflows/ci.yml`) runs all of the above (the editor job rebuilds the WASM first, so browser
tests exercise the interpreter in the same commit); `pages.yml` deploys the editor to GitHub Pages and then
runs the browser tests against the live URL.

## Architecture

```
source → lexer (pkg/lexer) → parser (pkg/parser) → AST (pkg/ast)
       → Interpreter.Load: activate @layers, purity annotations, evaluate fn definitions,
                           static checks (pkg/interpreter/check.go)
       → Interpreter.Execute: evaluate the main expression
pkg/runner   wraps the whole pipeline: Run / Describe → structured Result with located Issues,
             never panics. Used by cmd/layer, cmd/wasm and tests.
pkg/sourcefile  splits a .layer file into editor parts (header comments, layers with the comments above them,
             conditions, purity, blend mode, main). Uses lexer.TokenizeWithComments; no comment may be lost.
pkg/layers   LayerContext: layer order, per-layer definitions, purity flags, blend mode.
```

Key interpreter files (`layer-go/pkg/interpreter/`):
- `interpreter.go` — `Closure`, `Eval`, blend modes (`lookupWithBlend`), `Load`/`Execute`, runtime purity checks
- `check.go` — static checks: undefined names, unknown/inactive layers, purity violations (all reported at once)
- `values.go` — `RuntimeError` (position + Layer call trace), `CheckError`, `Show` (display format), `typeName`
- `describe.go` — stack/resolution description and call graph (references + the layers answering each +
  every use's position, via the checker's `onRef` hook), used by the editor's "who answers each call?" panel
  and program graph
- `env.go` — local scopes: `Env` is an immutable linked list (`bind` adds a name in front, `nil` = top level), so
  closures share it instead of copying maps
- `limits_js.go` / `limits_other.go` — recursion limits; under WASM, deep calls hop goroutines (see below)
- `core_layer.go`, `debug_layer.go`, `ui_layer.go`, `data_layer_native.go` / `data_layer_wasm.go` — built-ins

## Language semantics worth knowing

- **Resolution**: unqualified names resolve top-down through active layers (open recursion — recursive calls
  re-enter the top of the stack). `core.f(x)` targets one layer. `core` is always the bottom layer.
- **Speed**: pictures run the program once per frame. Name resolution is cached (`LayerContext.Resolve`, cleared
  by every change to the stack: keep it so when adding one) and arithmetic on two numbers skips the layer lookup
  (`numberOp` in core_layer.go must agree with the operators defined there; a test compares them). Measure with
  `go test ./pkg/runner -bench Scene -run xxx`.
- **Grouping**: `^` groups from the right, and is stronger than a minus sign (`-2 ^ 2` is -4); `not` applies to a whole comparison (`not a == b` is `not (a == b)`) but is
  stronger than `and`. Commas between items are required, a trailing one is allowed (`Parser.separator`).
- **`and` / `or` short-circuit** in `Eval`, before the operator lookup; the static checks still walk both sides.
- **Activation**: with an `@layers [...]` directive, only listed layers are active; a declared but unlisted
  `@layer x { }` block is inactive (the editor's "hidden" layers). Without a directive, all declared layers are
  active. Conditions (`debug if env == "dev"`) are evaluated at load time from `SetVar` / CLI `-D` values.
- **Layer bodies contain only `fn` definitions.** A function body is a single expression; sequence steps with
  `let _ = step in next`. There are no `{ stmt; stmt }` blocks (`{` starts a record).
- **Strings**: double-quoted strings interpolate `{expr}` (unless `{` is followed by whitespace, a quote, `\` or
  `}`; `\{` escapes). Single-quoted strings never interpolate.
- **`if c then a else b`** — `if`/`then`/`else`/`when`/`blend` are soft keywords (lexed as identifiers).
- **Records**: `r.field` is field access when `r` is a local value, layer access otherwise (`core.f`); locals
  shadow layer names. `{r | f: v}` (Elm) copies with replaced fields, which must already exist.
- **Apps**: `app({init, update, view})` (ui built-in) returns `*interpreter.App`. Models and messages are plain
  data (`CheckData`/`EncodeData`/`DecodeData` in `data.go`; floats keep a `.0` so ints/floats round-trip).
  `runner.Run` drives apps statelessly: `Options.Model` (JSON) + `Messages` (JSON) / `Send` (Layer expressions)
  → `Result.Model`/`ModelText`/`Display` (view XML; a list of components becomes a column). Handlers render as
  JSON attributes (`on_click`, `on_input`). The ui layer is always pure: a page is a value, the runtime has the
  effects. `xy_pad`'s `on_change` tag sends `{tag: {x, y}}`. `onclick`/`target` props are errors that explain the replacement.
- **Purity**: `core`, `ui` and custom layers are pure; `debug`/`data` impure; `@layer<impure> name` opts in.
  Enforced statically (check.go) and at runtime.
- **Blend modes**: `@layers [...] blend: chain` (all names) or `blend: {fetch: fallback, _: chain}` (per
  function; `_` = default). `LayerContext.BlendModeFor(name)` resolves the mode. Combining modes
  (chain/collect/fallback) apply once per outermost call: `Interpreter.combining` tracks names being combined,
  and inside one an unqualified call from a layer defining the name resolves to that layer (recursion stays
  local). `override` keeps open recursion. `fallback` skips a failing layer but logs a `[WARN]` line.
- **Output**: `log`, `trace`, `print`, ... go through `Interpreter.emit` → `LogSink` (stderr in the CLI;
  collected into `Result.Logs` for the editor). Never write to `os.Stdout`/`os.Stderr` from built-ins.
- **Errors**: build them with `i.error(node, msg)` (positioned `*RuntimeError`); errors from Go built-ins are
  positioned at the call site by `i.wrap`. Messages should use `typeName(v)` (Layer type names), not `%T`.
- **WASM stack**: the browser's native stack is ~1 MB. `Closure.Call` evaluates on a fresh goroutine every
  `stackHopEvery` calls under WASM (parking unwinds the native stack); without this, ~2000-deep recursion
  killed the Go runtime permanently. Keep this in mind before restructuring `Closure.Call`.

## Common workflows

**Add a built-in function**: define it in the right `Setup*Layer` with `lc.Define(...)` (use `callValue` /
`isCallable` to accept any function value, `Show` to format values); add tests in
`pkg/interpreter/*_test.go`; document it in LANGUAGE_SPEC.md; if it lives in an optional layer, add it to
`builtinProviders` in `check.go` (better "undefined name" message) and to `BUILTINS` in
`visual-editor/frontend/src/language/layerLanguage.ts` (highlighting/completion); rebuild WASM.

**Change syntax**: update `pkg/lexer` / `pkg/parser` / `pkg/ast`, then evaluation in `interpreter.go`, the
walker in `check.go` (or names will be reported as undefined or skipped), and the Monaco tokenizer.

**Add a built-in layer**: `Setup<Name>Layer(lc, interp)`, register it in `Interpreter.EnableLayer` (with its
purity), add a color in `visual-editor/frontend/src/program.ts` (`LAYER_COLORS`) and the name to
`BUILTIN_LAYERS` in `src/types/index.ts`.

**Blend-mode animations** (`docs/images/blend/*.svg`, shown in README, LANGUAGE_SPEC and the editor's Help) are
generated: edit `docs/images/blend/generate.mjs` (scenarios, timings, layout) and run
`node docs/images/blend/generate.mjs`; CI fails if the committed SVGs differ from its output. They are pure
CSS-keyframe SVGs (they animate inside `<img>`, including on GitHub) and show their final frame under
`prefers-reduced-motion`.

**Examples and docs are tested**: every `examples/*.layer` must run (a `# Result: ...` comment is compared
with the output; an app's `# Send: <msg>` lines are sent in order and the final model is compared with
`# Model: ...`; `# Define: name=value` lines are passed as `-D`), and every ```` ```layer ```` block in README.md that starts with `@layers` must run
(`layer-go/cmd/layer/main_test.go`). Start an intentionally failing README snippet with a comment line.

## Visual editor notes

- `src/program.ts` assembles editor state into a program (`buildProgram`) and maps interpreter positions back
  to a layer + line (`locateIssue`); the editor's layer order is top-first, the program's is bottom-first.
- Live diagnostics call `describeLayer` (debounced) on every edit; runs call `executeLayer`.
- Number scrubbing (`src/language/numberScrub.ts`): ⌥/Alt + drag on a number literal. Listeners go on
  `editor.getContainerDomNode()` — `getDomNode()` is replaced whenever the model (buffer) changes. App
  re-runs live (`src/liveRuns.ts`: one waiting run at most; stops after a slow run until the release). Tests drive undo with
  `editor.trigger(…, 'undo')`: Monaco's keybindings follow the user agent, which says Windows in Playwright.
- Program graph (`src/graph.ts` model/layout, `components/ProgramGraph.tsx`): rows = layers, columns = function
  names. It renders nothing while hidden but keeps its state (focus, filters). Blend-mode hover previews
  re-describe the program with the previewed `BlendSettings` (App's `blendPreview`). Graph edits
  (`src/repatch.ts`: re-patching, pass-through sockets) rewrite code at `Reference.uses` positions — columns
  count code points, not UTF-16 units — after checking the text there; App refuses them when the
  description is older than the program (`describedSource`). They re-run like structural changes and keep
  one undo snapshot. Tests find cords by `data-cord` and click points from `getPointAtLength`.
  A node's radial menu (`components/RadialMenu.tsx`, right-click / Shift+F10) keeps every action in a fixed
  place and disables the ones that don't apply, with the reason. Wrapping adds a layer above the answering
  definition (`repatch.ts` `wrapInLayer`); hiding a layer is a graph edit too, so both can be undone. It
  portals with `react-dom`'s `createPortal`: MUI's `Portal` mounts its children a render late, after the
  effect that focuses the menu. Playwright waits forever to click an `aria-disabled` item: use `force`.
- Blend dial (`components/BlendDial.tsx`, graph column headers): turning previews the rewiring (`blendPreview`)
  and shows each mode's result from preview runs — `executeLayer(source, {preview: true})` /
  `runner.Options.Preview`: the data layer's in-memory store is restored (`interpreter.KeepStore`) and its
  file-changing built-ins fail. Use preview runs for any program the user hasn't chosen. Comparing stops
  after a run slower than 150 ms. Don't hide a focused control with `visibility: hidden`: it loses focus.
- Apps: `App.tsx` keeps an `AppSession` (every step: message, model, view) for the inspector and time travel;
  each message is `executeLayer(source, {model, messages: [msg]})` — never splice user text into source.
  App operations go through a queue so rapid events apply in order. Run/structural changes re-render with the
  current model (hot reload); Restart starts from init. Input keystrokes are merged into one history entry
  (`AppStep.group`).
- `xy_pad` (`components/XYPad.tsx`, rendered by UIPreview): drags send `{tag: {x, y}}` through `onPadDrag`;
  App sends only the latest waiting position (positions are absolute) and stops live runs after a slow one
  (`src/liveRuns.ts`, shared with number scrubbing). The point shows the props (the model), a ring the
  pointer. The interpreter fills in its default ranges and steps, so the XML is complete.
- Pictures (prototype): `scene({...})` (`pkg/interpreter/scene.go`, `Result.Scene`, kind `scene`) puts App in
  `sceneMode`: `components/Stage.tsx` replaces the output panel and runs the program once per frame with `t`
  (`Program.usesScene` decides whether `t` is passed). The stage re-runs by itself after any change, so App's own
  re-runs do nothing then (`rerun`, `rerunNowRef`). App only sees the time in quarter seconds (`sceneTime`), and
  only when a condition reads `t`. Shapes must keep every field: effects use `{s | ...}`, which can't add one.
- Exported pages: one `.html` with the gzipped interpreter, the player `src/player/page.ts` and the `.layer` source.
  `pagePlugin.ts` builds it without a program (`page.html`, with `%LAYER_…%` marks); `src/exportPage.ts` (editor) and
  `layer-go/pkg/webpage` (`layer export`, which embeds a committed copy) fill it in, and must do it alike. After a
  change to the player, `program.ts` or the interpreter, run `pnpm build:page`: a Go test and CI fail on an old copy.
  Pages run what `pkg/sourcefile` splits, not the file itself: the split must keep its meaning. The player must not import
  React or MUI, nor fetch anything; it shares `program.ts`, `scene.ts`, `uiXml.ts`, `padSpec.ts` and
  `wasm/interpreter.ts` with the editor. A new ui component needs drawing twice: `UIPreview.tsx` and
  `player/view.ts`, which must reuse elements (a recreated input loses the focus at every key). The e2e tests open
  the exported file from the disk, offline.
- Player for other apps (`src/player/embed.ts`, `vite.embed.config.ts`): `gig_anim` keeps a copy of `dist-player/`
  (rebuild and copy it after changing the player, `program.ts`, `scene.ts` or the interpreter). Data from outside is a
  layer on top (`withData` in `player/run.ts`) whose functions return variables: never put values in source text. Only
  functions without parameters are replaced. The types in `embed.ts` can't refer to other files.
- Examples (`src/examples.ts`, `components/ExamplesDialog.tsx`): put a new `examples/*.layer` in a category there.
  A picture's thumbnail is a preview run at the `t` of its `# Define: t=…`. A first visit (nothing saved) opens
  `START_EXAMPLE`; the e2e `openEditor` helper then clicks New project to get the factorial, `visitEditor` doesn't.
- Hover preview (App's `layerPreview`, set after `PREVIEW_DELAY_MS` on a layer eye): the graph gets a
  description of the program with that layer toggled (`previewDescription`, shared with blend previews),
  the output a preview run (`previewOutput`); skipped after a slow run (`lastRunSlow`, set by every run).
  The previewed app view takes no messages.
- Conditions (`Layer.condition`, kept by `projectFromSplit`/`buildProgram`; shown and edited on the cards)
  read variables, the editor's `-D` (App's `vars`, only the names its conditions mention are passed:
  `conditionNames`). Every WASM call sets `runner.Options.DefaultVars`, so a variable without a value starts
  at its default (`interpreter.ConditionVar.Default`: the first literal a condition compares it with) and
  the description reports `variables` and `conditions`. The condition pad
  (`components/ConditionVariables.tsx`) paints `conditionGrid` (`runner.ConditionGrid`: the conditions
  evaluated over a grid, no layer code run); variable changes re-run through `LiveRuns`.
- Layer colors: core green, ui blue, debug orange, data purple.
- Browser tests live in `e2e/editor.spec.ts`. Requests to other sites are blocked in them; Monaco is served by the editor
  itself (`monacoPlugin.ts`), never by a CDN. They drive Monaco through `window.monaco` (`setCode` helper),
  navigate to `'./'` (never `'/'`, which breaks under the Pages sub-path), and find controls by role/label —
  keep MUI `Tooltip` titles and button texts stable or update the tests with them.

## Status

Implemented: interpreter, CLI, WASM editor, core/ui/debug/data layers, open recursion, blend modes, purity
(static + runtime), conditional layers, introspection (`@which`, `@inspect`, `@diff`), partial application.
Per-function blend modes, records (field access/update), interactive apps (model/update/view). Not implemented:
type inference (Hindley-Milner is specified only), modules, REPL.

## Docs

`LANGUAGE_SPEC.md` (reference), `docs/TUTORIAL.md`, `docs/ARCHITECTURE.md`, `docs/POSITIONING.md` (prior art),
`docs/IDEAS.md` (future work), `PHILOSOPHY.md`, `visual-editor/README.md`.
