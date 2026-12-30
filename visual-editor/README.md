# Layer Visual Editor

A browser editor for the Layer language where the layer stack is the main interface. It runs entirely
client-side: the Go interpreter is compiled to WebAssembly, so there is no server.

## Running it

```bash
cd layer-go && ./build-wasm.sh          # builds public/layer.wasm + wasm_exec.js (needs Go)
cd ../visual-editor/frontend
pnpm install
pnpm dev                                # http://localhost:5173
```

A prebuilt `public/layer.wasm` is committed, so `pnpm dev` also works without Go as long as you don't change
the interpreter. `pnpm build` produces a static site in `dist/` that can be hosted anywhere (it uses relative
URLs, so a sub-path such as GitHub Pages' `/layer/` works). The repository's
[`pages.yml`](../.github/workflows/pages.yml) workflow publishes it.

## What you can do

- **Layer stack (left).** Top layers answer calls first. Click the eye to hide a layer (it stays in the file
  but is not listed in `@layers`), drag to reorder, add custom layers, and click a custom layer's
  `pure`/`impure` badge to toggle `@layer<impure>`. `core` is pinned at the bottom because the interpreter
  always places it there. Hovering (or focusing) an eye **previews** the toggle before you click: the
  output shows a preview run without (or with) that layer, an app shows its view with the current model,
  and the program graph re-draws. After a run slower than 150 ms the output preview isn't run.
- **Conditions.** A layer listed with a condition (`bulk if weight >= 10`) shows it on its card; click it to
  edit it (empty removes it), or use **+ condition** on the selected card. The card says whether the
  condition holds. The variables the conditions read — `-D` on the command line — are listed under the
  stack, each starting at the first value a condition compares it with (`weight` at 10); set them there
  (strings offer the values they are compared with). With two numeric variables, a **pad** over them paints
  where each conditional layer is on: drag the point (or use the arrow keys) to set both, and the program
  re-runs as it moves; hover to see what a point would turn on. Try *Conditional layers: shipping prices*
  in the examples.
- **Scrub numbers.** Hold **⌥/Alt** over a number literal in the code and drag sideways to change it (Shift:
  steps of 10; decimals are kept). The program re-runs as the number changes, so the output (or a running
  app's view) follows the drag; after a run slower than 150 ms it waits for the release instead, since
  programs run on the page's main thread. The whole drag is one undo step. Digits in strings, comments and
  names are not numbers; a minus sign is only produced where it means negation (`f(-1)`, not `n - -1`).
- **Run** with the toolbar button or **⌘/Ctrl + Enter**. After the first run, toggling, reordering or changing
  the blend mode re-runs automatically, so you see the effect of each layer immediately.
- **Blend mode** selector in the toolbar: override, chain, collect, fallback.
- **Live diagnostics.** Syntax errors, undefined names, unknown layers and purity violations are reported as
  you type, as editor markers and as an error count on the layer card. Runtime errors in the Output panel
  show the layer, line and Layer call trace; click one to jump to it.
- **Who answers each call?** (tree icon). For every function, it lists which layers define it, which one
  answers under its blend mode, and which are shadowed. Functions defined in several layers get a mode
  selector, which writes per-function modes (`blend: {fetch: fallback}`) into the program.
- **Program graph** (cable icon, experimental). The whole program as patched modules: one row per active
  layer (top first, under `main`), one column per function name, so a function's definitions stack like the
  same pixel in image layers. Cords run from a caller to the definition that answers it: solid for calls,
  dash-dot for explicit `core.f`, dotted for functions passed as values, red dots for undefined names. A
  layer calling the definition below it, and open recursion climbing back up, run vertically in the column.
  To limit the view, hide layers (the chips), show built-ins or unreached definitions, or click a function
  to focus on it: what it uses, what uses it, or both, up to a **depth** you change by dragging the number
  sideways, dimmed or **isolated**. Hovering previews a focus or a layer; hovering a function's blend
  mode (the chip above its column) previews the rewiring before you pick it. Double-click opens the code.
  Functions defined in several layers also get a **blend dial** beside the chip: press it and move around
  it to turn it, and the graph previews each mode while the dial shows what the program returns with it
  (`✕` and the error when it fails); release to apply, Esc to cancel. Arrow keys turn it too, and
  double-click goes back to the stack's mode. The chip's menu shows the same results. To compare modes
  the program runs without lasting effects: the data layer's store is put back and file writes fail.
  The graph also edits the composition. Drag a cord onto another definition of the same name to **re-patch**
  it (`factorial` becomes `core.factorial`), or onto "through the stack" above its column to go back to
  `factorial`; click a cord for the same choices. Every use in the caller is rewritten and the program
  re-runs. A **+** socket in an empty cell adds a pass-through definition to that layer
  (`fn page(model) = ui.page(model)`), ready to change: that is how a function defined in one layer only
  gets a second definition to re-patch to (dragging its cord says so). The last change made in the graph
  can be undone there.
  Right-click a function for its **radial menu**: focus, open code, **wrap in a layer**, blend mode, hide
  its layer (turn it off, as the eye in the layer stack does), hide its row in the view. The actions are
  always in the same places, so you can also press the right button, flick toward one and release; the
  context-menu key or Shift+F10 opens it from the keyboard. One that doesn't apply stays dimmed and says
  why. Wrapping adds a layer just above the definition, `wrap_factorial` with
  `fn factorial(n) = debug.factorial(n)`: it answers in its place and does the same until you edit it
  (impure when the wrapped layer is).
- **Examples** opens a dialog with every program from [`examples/`](../examples/), in four groups: pictures
  (each drawn by running it), apps, combining layers, language basics. The first visit starts on a picture,
  *Lyrics*; **New project** gives a short factorial. **Open/Save** read and write `.layer` files (Save keeps hidden layers and comments: those above a layer move to the top of its code, and those at
  the top of the file are in the **About** card). Your work is also kept in the browser's localStorage between visits.
- **Export as a web page** saves the program as one `.html` file (about 2 MB) that runs without the editor and
  without a network: see below.
- **Interactive apps.** When the main expression returns `app({init, update, view})`, the Output panel runs
  it live with a model/message inspector (see below); a plain component is shown as a static UI.

## Pictures (prototype)

When the main expression returns `scene({shapes: [...]})` (*Lyrics* and the other pictures in the examples), the picture takes
the place of the output panel, beside the code, and plays as soon as it is opened. The program runs once per
frame with the time as `t`, so every edit, scrubbed number, reordered layer or hovered eye shows at once.
While the code is broken, the last version that ran keeps playing.

Under it: play/pause, a time slider, full screen, and a button per layer. The keys **1-9** switch the same layers
(also in full screen) and **space** pauses, once the picture is clicked. A layer with a condition on `t`, such as
`glitch if t % 8 > 6.5`, has a dashed button while it waits. A frame slower than 500 ms pauses the picture.

## Exported pages

**Export as a web page** (toolbar) makes one `.html` file with the program and the interpreter in it. It opens
from the disk in any recent browser; nothing is fetched.

- A **picture** fills the window. The keys **1-9** switch the layers, hidden ones included, **space** pauses and
  **f** (or a double click) goes full screen. The controls show when the pointer moves. If a layer can't be
  switched, because the program would fail, the picture goes on as it was and says why. The screen is asked to
  stay awake while it plays.
- An **app** shows its view only. Its model is kept in the browser between visits, under the project's name, so
  exporting a new version keeps it; **Start again** forgets it. A model that no longer fits the program is not used.
- Anything else shows its logs and its result.

Condition variables keep the values they have in the editor when you export. Files the program writes with the
data layer are kept in the browser too; the ones written in the editor are not in the page.

`layer export` makes the same page on the command line, without the editor:

```bash
layer export song.layer                         # writes song.html in the current folder
layer export -D env=dev -o demo.html app.layer  # a variable's value, another file name
```

It checks the program first, as `layer check` does, but doesn't run it. A variable that a condition reads and `-D`
doesn't give starts at its default, as in the editor. Without `-o`, a file that isn't an exported page is never
replaced.

Both fill in one page, built by `frontend/pagePlugin.ts`. The `layer` command contains a copy of it,
`layer-go/pkg/webpage/page.html`: run `pnpm build:page` after changing the player or rebuilding the interpreter.

## A picture in another app

`pnpm build:player` writes the player as a library in `frontend/dist-player/`, for another web app to copy:
`layer-player.js` (one module, no dependencies), its types, and the interpreter `layer.wasm.gz` (1.4 MB), which the
app loads itself. The pictures are `.layer` files, as **Save** writes them.

```js
import { startLayer, playPicture } from './layer-player.js'

await startLayer(await (await fetch('layer.wasm.gz')).arrayBuffer()) // once per page
const picture = playPicture(box, source, {
  data: { lines: [{ start: 1.2, end: 3.9, text: 'the night is a layer' }] },
  time: () => audio.currentTime,
  onProblem: problem => console.error(problem),
})
picture.update({ lines: otherLines })
picture.stop()
```

- **`data`** replaces what the picture's functions of the same names return: `lines` for `fn lines() = …`. It is a
  layer on top of the picture's own, so in the editor the picture plays with the samples it was written with. Names
  the picture has no function for (without parameters) are ignored. Values are plain data: records, lists, strings,
  numbers, booleans.
- **`time`** gives `t`, in seconds; the picture's `duration` then doesn't apply. Without it the picture runs by itself.
- When a frame fails, the last good one stays and `onProblem` says why; it gets `''` when frames work again.

*Song* (`examples/scene_song.layer`) is made for this: it takes `lines`, `colours` and `background`.

## Interactive apps

When the main expression returns `app({init, update, view})`, the Output panel runs the app:

- The view is rendered with Material UI (`view`, `text`, `button`, `input`, `row`/`column`). Buttons send
  their `on_click` message; inputs send `{tag: text}` for `on_input: "tag"` (numbers for `type: "number"`).
  Messages and models are plain data, passed to the interpreter as JSON — never pasted into source code.
- The inspector beside it shows the current **model** and every **message**. Click a message to go back to
  the state after it; the next message continues from there. Keystrokes in one input are merged into one
  history entry.
- An **`xy_pad`** in the view is a point you drag over two ranges, like the pads of synthesizers: it sends
  `{tag: {x, y}}` as it moves, so `update` runs and the view follows live. A drag, or a run of arrow-key
  presses, is one history entry. Its point shows the model; while you drag, a ring shows the pointer, so a
  model that doesn't follow it is visible (open the Rectangle example and show its `square` layer).
- **Run** again (or toggle, reorder or re-blend a layer) re-renders the app with the new code and keeps its
  model — hot reload. **Restart** starts again from `init`.

Each message is one `executeLayer(source, {model, messages: [msg]})` call: the interpreter keeps no state
between events, the editor keeps the history. A main expression that returns a plain component is shown as a
static UI.

## Code map

```
frontend/src/
  App.tsx                     state, toolbar, running, app sessions (messages, time travel, hot reload)
  program.ts                  editor state ⇄ Layer source; maps errors back to layers
  scene.ts                    a picture's data, drawn on a canvas
  graph.ts                    program graph: nodes/cords from describeLayer, focus, layout, cord routing
  repatch.ts                  edits from the graph: re-patch a reference, add a pass-through, wrap in a layer
  exportPage.ts               makes an exported page: puts the program in the page of pagePlugin.ts
  uiXml.ts, padSpec.ts        views and xy_pads as data, shared by the editor and the player
  player/                     the script of exported pages: plain DOM, no React
    page.ts                   starts the interpreter, then shows a picture, an app or a result
    run.ts                    makes a .layer file ready to run, with data from outside
    picture.ts                plays a picture in a box
    view.ts                   draws a view, keeping the elements that are there
    embed.ts                  the player as a library for other apps (pnpm build:player)
  defaults.ts                 the project New project gives
  examples.ts                 bundles ../../examples/*.layer, their categories, the one a first visit opens
  storage.ts                  localStorage workspace
  language/layerLanguage.ts   Monaco syntax highlighting + completion for Layer
  language/numberScrub.ts     ⌥/Alt + drag on number literals (scrubbing)
  liveRuns.ts                 re-runs while dragging (scrubbing, xy_pad): one waiting run, none after a slow one
  components/
    LayerStack.tsx            layer cards, purity badges, diff pills
    CodeEditor.tsx            Monaco wrapper with error markers
    OutputConsole.tsx         logs, results, clickable errors, UI preview, app inspector
    UIPreview.tsx             renders ui-layer XML as live components; buttons/inputs send messages
    ResolutionPanel.tsx       "who answers each call?"
    ProgramGraph.tsx          the program graph (patch bay)
    BlendDial.tsx             rotary dial for a function's blend mode, with each mode's result
    RadialMenu.tsx            pie menu (a graph node's actions): click, flick or keys
    Stage.tsx                 plays a picture: one run per frame, time, layer switches
    SceneCanvas.tsx           a still picture inside a view
    XYPad.tsx                 the ui layer's xy_pad (UIPreview renders it)
    ScrubNumber.tsx           a number changed by dragging sideways (graph depth)
    ExamplesDialog.tsx        the examples by category, with drawn thumbnails for the pictures
    HelpDialog.tsx
  wasm/
    layerWasm.ts              loads public/layer.wasm; typed run/describe/split calls
    interpreter.ts            starts the Go module and calls it (also used by the player)
    browserFileSystem.ts      data-layer file I/O backed by localStorage
```

The WASM module exports three functions returning JSON (see
[`layer-go/cmd/wasm/main.go`](../layer-go/cmd/wasm/main.go)): `executeLayer(source, appStateJSON?)`,
`describeLayer(source)` and `parseLayerFile(source)`.

## Checks

```bash
pnpm typecheck && pnpm lint && pnpm build
pnpm exec playwright install chromium     # once
pnpm test:e2e                             # browser tests: builds, serves dist/, runs e2e/*.spec.ts
E2E_BASE_URL=https://jeanlazarou.github.io/layer/ pnpm test:e2e   # against a deployed copy
```

The browser tests cover running, hiding layers, live diagnostics, located runtime errors, apps (messages,
inputs, xy_pad drags, time travel, hot reload, Restart, collected panels, persistence), examples, per-function blend
modes, autosave across reloads, and the help dialog. CI runs them on every
push and again against the live site after each Pages deploy.

## Known limitations

- Monaco's files are served with the editor (`frontend/monacoPlugin.ts` copies them from the `monaco-editor` package),
  not from a CDN, and so is the Roboto font: the editor loads nothing from other sites.
- Programs run on the main thread; a very long computation blocks the page until it finishes. Runaway
  recursion stops with an error at a depth of 20,000 calls.
