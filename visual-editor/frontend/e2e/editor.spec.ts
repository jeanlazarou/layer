import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { build } from 'vite'

// Each test starts from a fresh browser context: localStorage is empty and the
// editor opens on a picture. Most tests then start a new project, which is the
// default one (debug wrapping core.factorial).

// Nothing may depend on another site: one that is slow would fail tests at random.
test.beforeEach(async ({ context, baseURL }) => {
  const own = new URL(baseURL!).origin
  await context.route(url => /^https?:$/.test(url.protocol) && url.origin !== own, route => route.abort())
})

/** Open the editor on the default project. */
async function openEditor(page: Page) {
  await visitEditor(page)
  await expect(page.getByRole('region', { name: 'Picture' })).toBeVisible()
  page.once('dialog', dialog => void dialog.accept())
  await page.getByRole('button', { name: 'New project' }).click()
  await expect(page.getByText('> Ready.')).toBeVisible()
}

/** Go to the editor and wait for the interpreter-backed UI and Monaco. */
async function visitEditor(page: Page) {
  await page.goto('./')
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible()
  await page.waitForFunction(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const monaco = (window as any).monaco
    return !!monaco && monaco.editor.getEditors().length > 0
  })
}

/** Replace the code of the buffer currently shown in the editor. */
async function setCode(page: Page, code: string) {
  await page.evaluate(text => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const monaco = (window as any).monaco
    monaco.editor.getEditors()[0].getModel().setValue(text)
  }, code)
}

function markers(page: Page) {
  return page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).monaco.editor.getModelMarkers({}).map((m: { message: string }) => m.message),
  )
}

function layerCard(page: Page, name: string) {
  return page.locator('.MuiCard-root').filter({ has: page.locator('p', { hasText: new RegExp(`^${name}$`) }) })
}

async function run(page: Page) {
  await page.getByRole('button', { name: 'Run', exact: true }).click()
}

async function openExample(page: Page, title: RegExp) {
  await page.getByRole('button', { name: 'Examples' }).click()
  await page.getByRole('dialog', { name: 'Examples' }).getByRole('button', { name: title }).click()
  await expect(page.getByText(/^Opened /)).toBeVisible()
}

const output = (page: Page) => page.locator('body')

const CORE_FACTORIAL = 'fn factorial(n) =\n  match n with\n  | 0 -> 1\n  | n -> n * factorial(n - 1)'

test('running the default project shows the debug layer logs and the result', async ({ page }) => {
  await openEditor(page)
  await run(page)
  await expect(output(page)).toContainText('⇒ 120')
  await expect(output(page)).toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('[INFO] factorial(0)')
})

test('hiding a layer re-runs the program without it', async ({ page }) => {
  await openEditor(page)
  await run(page)
  await expect(output(page)).toContainText('[INFO] factorial(5)')

  await layerCard(page, 'debug').locator('button[title="Disable layer"]').click()
  await expect(output(page)).not.toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('⇒ 120')

  await layerCard(page, 'debug').locator('button[title="Enable layer"]').click()
  await expect(output(page)).toContainText('[INFO] factorial(5)')
})

test('hovering a layer eye previews the output and the graph before the click', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }) // nodes move at once when the layout changes
  await openEditor(page)
  await run(page)
  await expect(output(page)).toContainText('[INFO] factorial(5)')

  const eye = layerCard(page, 'debug').locator('button[title="Disable layer"]')
  await eye.hover()
  await expect(page.getByText('● preview without debug')).toBeVisible()
  await expect(output(page)).not.toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('⇒ 120')
  await expect(layerCard(page, 'debug')).toContainText('→ hidden (preview)')
  await page.getByText('Layer Stack').hover() // away from the eye: the real output is back
  await expect(page.getByText('● preview without debug')).toHaveCount(0)
  await expect(output(page)).toContainText('[INFO] factorial(5)')

  // The graph previews it too; clicking applies it and ends the preview.
  await page.getByRole('button', { name: 'Program graph' }).click()
  await expect(page.getByRole('button', { name: 'debug.factorial', exact: true })).toBeVisible()
  await eye.hover()
  await expect(page.getByText('● previewing without debug · click the eye to apply')).toBeVisible()
  await expect(page.getByRole('button', { name: 'debug.factorial', exact: true })).toHaveCount(0)
  await eye.click()
  await expect(layerCard(page, 'debug').locator('button[title="Enable layer"]')).toBeVisible()
  await expect(page.getByText(/● preview/)).toHaveCount(0) // still hovered: no preview of toggling back
  await expect(output(page)).not.toContainText('[INFO] factorial(5)')

  // Focusing an eye previews too: data is hidden, so "with data".
  await layerCard(page, 'data').locator('button[title="Enable layer"]').focus()
  await expect(page.getByText('● preview with data')).toBeVisible()
})

test('conditional layers: the condition pad sets the variables, and the stack and the output follow', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Conditional layers/)
  // The conditions are kept, and saved.
  await expect(page.getByRole('button', { name: 'Edit the condition of bulk' })).toHaveText('if weight >= 10')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as .layer file' }).click()])
  expect(await readFile((await download.path())!, 'utf8')).toContain('@layers [core, bulk if weight >= 10, remote if distance > 200, express if distance < 50 and weight < 5] blend: chain')

  await run(page)
  // The variables start at the first value a condition compares them with.
  const vars = page.getByRole('group', { name: 'Condition variables' })
  await expect(vars.getByRole('spinbutton', { name: 'weight' })).toHaveValue('10')
  await expect(vars.getByRole('spinbutton', { name: 'distance' })).toHaveValue('200')
  await expect(output(page)).toContainText('10 kg over 200 km: 18')
  await expect(layerCard(page, 'bulk')).toContainText('Active: the condition holds')
  await expect(layerCard(page, 'remote')).toContainText('Off: the condition is false')

  // The pad paints where each layer is on.
  const pad = vars.getByRole('slider', { name: 'Condition pad: weight and distance' })
  for (const name of ['bulk', 'remote', 'express']) await expect(pad.locator(`[data-region="${name}"]`)).toHaveCount(1)
  // Dragging sets both variables and re-runs live: the bottom-left corner is weight 0, distance 0.
  const box = (await pad.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 2, box.y + box.height - 2, { steps: 6 })
  await expect(output(page)).toContainText('0 kg over 0 km: 8')
  await page.mouse.up()
  await expect(pad).toHaveAttribute('aria-valuetext', 'weight 0, distance 0')
  await expect(layerCard(page, 'express')).toContainText('Active: the condition holds')
  await expect(layerCard(page, 'bulk')).toContainText('Off: the condition is false')
  // Hovering tells what a point would turn on, without running it.
  await page.mouse.move(box.x + box.width - 4, box.y + 4)
  const readout = vars.getByTestId('condition-pad-readout')
  await expect(readout).toHaveAttribute('title', 'weight 20, distance 400: turns on bulk, remote')
  // Two lines, whatever the values: the panel doesn't jump while the pointer moves.
  const height = (await readout.boundingBox())!.height
  await page.mouse.move(box.x + 4, box.y + box.height - 4)
  await expect(readout).toHaveAttribute('title', 'weight 0, distance 0: turns on express')
  expect((await readout.boundingBox())!.height).toBe(height)
  await page.mouse.move(box.x + box.width - 4, box.y + 4)
  await expect(output(page)).toContainText('0 kg over 0 km: 8')
  // Keys move the point a step (Shift: ten).
  await pad.focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowUp')
  await expect(output(page)).toContainText('4 kg over 40 km: 24')

  // Typed values too; a reset goes back to the default.
  await vars.getByRole('spinbutton', { name: 'weight' }).fill('12')
  await vars.getByRole('spinbutton', { name: 'distance' }).fill('300')
  await expect(output(page)).toContainText('12 kg over 300 km: 36')
  await vars.getByRole('button', { name: 'Reset weight to its default' }).click()
  await expect(output(page)).toContainText('10 kg over 300 km: 33')
})

test('a layer given a condition in the stack reads a variable listed under it', async ({ page }) => {
  await openEditor(page)
  await run(page)
  await expect(output(page)).toContainText('[INFO] factorial(5)')
  await layerCard(page, 'debug').click()
  await page.getByRole('button', { name: 'Add a condition to debug' }).click()
  await page.getByRole('textbox', { name: 'Condition of debug' }).fill('env == "dev"')
  await page.keyboard.press('Enter')
  // env starts at "dev": the condition holds.
  await expect(layerCard(page, 'debug')).toContainText('Active: the condition holds')
  const vars = page.getByRole('group', { name: 'Condition variables' })
  const env = vars.getByRole('textbox', { name: 'env' })
  await expect(env).toHaveValue('dev')
  await env.fill('prod')
  await expect(layerCard(page, 'debug')).toContainText('Off: the condition is false')
  await expect(output(page)).not.toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('⇒ 120')
  await vars.getByRole('button', { name: 'env = "dev"' }).click()
  await expect(output(page)).toContainText('[INFO] factorial(5)')

  // A condition that fails says why.
  const condition = page.getByRole('button', { name: 'Edit the condition of debug' })
  await condition.click()
  await page.getByRole('textbox', { name: 'Condition of debug' }).fill('env > 3')
  await page.keyboard.press('Enter')
  await expect(layerCard(page, 'debug')).toContainText('Off: the condition fails')
  await expect(output(page)).toContainText("error evaluating condition for layer 'debug'")

  // Escape cancels an edit; an empty condition removes it.
  await condition.click()
  await page.getByRole('textbox', { name: 'Condition of debug' }).fill('false')
  await page.keyboard.press('Escape')
  await expect(condition).toHaveText('if env > 3')
  await condition.click()
  await page.getByRole('textbox', { name: 'Condition of debug' }).fill('')
  await page.keyboard.press('Enter')
  await expect(condition).toHaveCount(0)
  await expect(vars).toHaveCount(0)
  await expect(output(page)).toContainText('[INFO] factorial(5)')
})

test('the resolution panel shows which layer answers each call', async ({ page }) => {
  await openEditor(page)
  const panel = page.getByText('Who answers each call?').locator('..')
  await expect(panel).toContainText('factorial()')
  await expect(panel).toContainText('page()')
  await expect(panel).toContainText('update()')
})

test('typing a mistake shows a live diagnostic before running', async ({ page }) => {
  await openEditor(page)
  await layerCard(page, 'core').click()
  await setCode(page, CORE_FACTORIAL.replace('factorial(n - 1)', 'factorail(n - 1)'))

  await expect.poll(() => markers(page)).toContainEqual(expect.stringContaining("undefined name 'factorail'"))
  await expect(page.getByText('1 error', { exact: true })).toBeVisible()
})

/** The code shown in the editor. */
function editorCode(page: Page) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return page.evaluate(() => (window as any).monaco.editor.getEditors()[0].getModel().getValue() as string)
}

/** Screen point inside the character at line:column of the shown buffer. */
function charPoint(page: Page, line: number, column: number) {
  return page.evaluate(
    ([lineNumber, column]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const editor = (window as any).monaco.editor.getEditors()[0]
      const pos = editor.getScrolledVisiblePosition({ lineNumber, column })
      const box = editor.getDomNode().getBoundingClientRect()
      return { x: box.left + pos.left + 3, y: box.top + pos.top + pos.height / 2 }
    },
    [line, column],
  )
}

test('Alt-dragging a number changes it and re-runs the program as it changes', async ({ page }) => {
  await openEditor(page)
  await page.getByText('Main Expression').click()
  await setCode(page, 'factorial(5) # not 5')
  await run(page)
  await expect(output(page)).toContainText('⇒ 120')

  // 5 px per step: drag 10 px right → 7, the output follows before the release.
  const five = await charPoint(page, 1, 11)
  await page.keyboard.down('Alt')
  await page.mouse.move(five.x, five.y)
  await page.mouse.down()
  await page.mouse.move(five.x + 10, five.y, { steps: 4 })
  await expect.poll(() => editorCode(page)).toBe('factorial(7) # not 5')
  await expect(output(page)).toContainText('⇒ 5040')
  await page.mouse.move(five.x - 15, five.y, { steps: 4 })
  await expect.poll(() => editorCode(page)).toBe('factorial(2) # not 5')
  await expect(output(page)).toContainText('⇒ 2')
  await page.mouse.move(five.x + 30, five.y, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => editorCode(page)).toBe('factorial(11) # not 5')
  await expect(output(page)).toContainText('⇒ 39916800')

  // A digit in a comment is not a number literal.
  const inComment = await charPoint(page, 1, 20)
  await page.mouse.move(inComment.x, inComment.y)
  await page.mouse.down()
  await page.mouse.move(inComment.x + 30, inComment.y, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  expect(await editorCode(page)).toBe('factorial(11) # not 5')

  // The whole drag is one undo step. (Monaco's command, not a shortcut: its
  // keybindings follow the user agent, which says Windows, not the real OS.)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await page.evaluate(() => (window as any).monaco.editor.getEditors()[0].trigger('test', 'undo', null))
  await expect.poll(() => editorCode(page)).toBe('factorial(5) # not 5')
})

test('runtime errors point at the layer and line, and clicking one jumps there', async ({ page }) => {
  await openEditor(page)
  await layerCard(page, 'core').click()
  await setCode(page, CORE_FACTORIAL.replace('factorial(n - 1)', 'factorial(n - 1) + "x"'))
  await expect.poll(() => markers(page)).toEqual([])

  await run(page)
  const error = page.getByText(/runtime error/).locator('..')
  await expect(error).toContainText('at core:4:')
  await expect(error).toContainText('operator + needs two numbers or two strings, got integer and string')

  // Jump from another buffer back to the failing layer.
  await page.getByText('Main Expression').click()
  await error.click()
  await expect(page.getByText('pure layer')).toBeVisible()
})

const RUN_APP = 'app({init: init(), update: update, view: page})'

async function startDefaultApp(page: Page) {
  await openEditor(page)
  await page.getByText('Main Expression').click()
  await setCode(page, RUN_APP)
  await run(page)
  await expect(output(page)).toContainText('5! = 120')
}

const model = (page: Page) => page.getByLabel('app model')
const messages = (page: Page) => page.getByLabel('app messages')

test('an app runs live: buttons and inputs send messages, the model is shown', async ({ page }) => {
  await startDefaultApp(page)
  await expect(model(page)).toHaveText('{n: 5}')

  await page.getByRole('button', { name: '+1' }).click()
  await expect(output(page)).toContainText('6! = 720')

  await page.getByLabel('n', { exact: true }).fill('10')
  await expect(output(page)).toContainText('10! = 3628800')
  await expect(model(page)).toHaveText('{n: 10}')
  await expect(messages(page)).toContainText('init')
  await expect(messages(page)).toContainText('"inc"')
  await expect(messages(page)).toContainText('{set_n: 10}')
})

test('clicking a past message goes back to that state', async ({ page }) => {
  await startDefaultApp(page)
  await page.getByRole('button', { name: '+1' }).click()
  await page.getByRole('button', { name: '+1' }).click()
  await expect(output(page)).toContainText('7! = 5040')

  await messages(page).getByText('init').click()
  await expect(output(page)).toContainText('5! = 120')
  await expect(model(page)).toHaveText('{n: 5}')

  // A new message continues from the selected state; later ones are dropped.
  await page.getByRole('button', { name: '−1' }).click()
  await expect(output(page)).toContainText('4! = 24')
  await expect(messages(page).locator('li')).toHaveCount(2)
})

test('toggling a layer re-renders a running app and keeps its state', async ({ page }) => {
  await startDefaultApp(page)
  await page.getByRole('button', { name: '+1' }).click()
  await expect(output(page)).toContainText('6! = 720')
  await expect(output(page)).toContainText('[INFO] factorial(6)')

  await layerCard(page, 'debug').locator('button[title="Disable layer"]').click()
  await expect(output(page)).not.toContainText('[INFO] factorial(6)')
  await expect(output(page)).toContainText('6! = 720')
  await expect(model(page)).toHaveText('{n: 6}')

  await page.getByRole('button', { name: 'Restart' }).click()
  await expect(output(page)).toContainText('5! = 120')
  await expect(messages(page).locator('li')).toHaveCount(1)
})

test('an xy_pad sends both numbers in one message, one history entry per drag', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /^Rectangle/)
  await run(page)
  const pad = page.getByRole('slider', { name: 'Size' })
  await expect(pad).toHaveAttribute('aria-valuetext', 'width 4, height 3')

  // Both ranges are 1..10; the pad keeps a 10 px margin so the ends can be reached.
  const box = (await pad.boundingBox())!
  const at = (w: number, h: number) => [box.x + 10 + ((box.width - 20) * (w - 1)) / 9, box.y + box.height - 10 - ((box.height - 20) * (h - 1)) / 9] as const
  await page.mouse.move(...at(4, 3))
  await page.mouse.down()
  await page.mouse.move(...at(7, 5), { steps: 6 })
  await expect(output(page)).toContainText('7 × 5: area 35, perimeter 24') // update ran, before the release
  await page.mouse.move(...at(8, 2), { steps: 6 })
  await page.mouse.up()
  await expect(model(page)).toHaveText('{area: 16, height: 2, perimeter: 20, width: 8}')
  await expect(messages(page).locator('li')).toHaveCount(2)
  await expect(messages(page).locator('li').nth(1)).toHaveText('{size: {x: 8, y: 2}}')

  // Arrow keys move one step; a run of presses is one entry.
  await pad.press('ArrowUp')
  await pad.press('ArrowUp')
  await expect(model(page)).toHaveText('{area: 32, height: 4, perimeter: 24, width: 8}')
  await expect(messages(page).locator('li')).toHaveCount(3)

  // The square layer keeps the sides equal: the point shows the model, a ring the pointer.
  await layerCard(page, 'square').locator('button[title="Enable layer"]').click()
  await page.mouse.move(...at(8, 4))
  await page.mouse.down()
  await page.mouse.move(...at(6, 9), { steps: 6 })
  await expect(model(page)).toHaveText('{area: 36, height: 6, perimeter: 24, width: 6}')
  await expect(pad).toHaveAttribute('aria-valuetext', 'width 6, height 6')
  await expect(pad.locator('[data-pointer]')).toHaveCount(1)
  await page.mouse.up()
  await expect(pad.locator('[data-pointer]')).toHaveCount(0)
  await expect(messages(page).locator('li').nth(3)).toHaveText('{size: {x: 6, y: 9}}')

  await messages(page).getByText('init').click()
  await expect(pad).toHaveAttribute('aria-valuetext', 'width 4, height 3')
})

test('ui is shown as a pure layer, debug as an impure one', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /counter/i)
  await expect(layerCard(page, 'ui')).toContainText('pure')
  await expect(layerCard(page, 'ui')).not.toContainText('impure')
  await expect(layerCard(page, 'debug')).toContainText('impure')
})

test('the fallback example loads its blend mode and impure layer, and runs', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Blend mode: fallback/)
  await expect(page.getByRole('combobox', { name: 'Blend mode', exact: true })).toHaveText('blend: fallback')
  await expect(layerCard(page, 'cache')).toContainText('impure')

  await run(page)
  await expect(output(page)).toContainText('⇒ ["cached-hello", "computed-value-for-something-new"]')
  await expect(page.getByText('fetch()')).toBeVisible()
})

test('functions can choose their own blend mode in the resolution panel', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Per-function blend modes/)
  const fetchMode = page.getByLabel('blend mode for fetch')
  await expect(fetchMode).toHaveValue('fallback')
  await expect(page.getByLabel('blend mode for total')).toHaveValue('chain')

  await run(page)
  await expect(output(page)).toContainText('⇒ [37.5, "cached", "computed:other"]')

  // Switch fetch to override: only the cache answers, so a miss stays a miss.
  await fetchMode.selectOption('override')
  await expect(output(page)).toContainText('⇒ [37.5, "cached", "?"]')

  // Saving writes the per-function modes back into the @layers directive.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as .layer file' }).click()])
  const saved = await readFile((await download.path())!, 'utf8')
  expect(saved).toContain('@layers [core, data, tax, cache] blend: {fetch: override, total: chain}')
})

test('the program graph shows the whole program and focuses on part of it', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Program graph' }).click()
  const node = (name: string) => page.getByRole('button', { name, exact: true })
  for (const name of ['main', 'debug.factorial', 'core.factorial', 'ui.page', 'core.init', 'core.update']) {
    await expect(node(name)).toBeVisible()
  }

  // Built-ins only on request.
  await expect(node('debug.log')).toHaveCount(0)
  await page.getByRole('button', { name: 'built-ins' }).click()
  await expect(node('debug.log')).toBeVisible()

  // Focus on core.factorial and hide the rest: one step away is only
  // debug.factorial (it calls core.factorial, and open recursion calls it back).
  await node('core.factorial').click()
  await page.getByRole('button', { name: 'isolate' }).click()
  await expect(node('debug.factorial')).toBeVisible()
  await expect(node('ui.page')).toHaveCount(0)
  await expect(node('core.update')).toHaveCount(0)

  // Scrub the depth: two steps reach everything that uses factorial().
  const depth = page.getByRole('spinbutton', { name: 'depth' })
  await depth.focus()
  await page.keyboard.press('ArrowRight')
  await expect(depth).toHaveAttribute('aria-valuenow', '2')
  await expect(node('ui.page')).toBeVisible()
  await expect(node('main')).toBeVisible()
  await expect(node('core.update')).toHaveCount(0)

  // Open the code of the focused definition.
  await page.getByRole('button', { name: 'open code' }).click()
  await expect(page.getByRole('button', { name: 'Program graph' })).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.monaco-editor')).toContainText('Pure functions')

  // The graph kept its focus.
  await page.getByRole('button', { name: 'Program graph' }).click()
  await expect(page.getByRole('button', { name: 'open code' })).toBeVisible()
  await node('core.factorial').focus()
  await page.keyboard.press('Escape')
  await expect(node('core.update')).toBeVisible()
})

test('the program graph previews and changes how a function blends', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Per-function blend modes/)
  await page.getByRole('button', { name: 'Program graph' }).click()
  for (const name of ['tax.total', 'core.total', 'cache.fetch', 'core.fetch']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
  }
  const totalMode = page.getByRole('button', { name: 'blend mode of total' })
  await expect(totalMode).toHaveText('total: chain ▾')

  await totalMode.click()
  await page.getByRole('menuitem', { name: /^Override/ }).hover()
  await expect(page.getByText('previewing blend mode')).toBeVisible()
  await page.getByRole('menuitem', { name: /^Override/ }).click()
  await expect(page.getByText('previewing blend mode')).toHaveCount(0)
  await expect(totalMode).toHaveText('total: override ▾')
  await expect(page.getByLabel('blend mode for total')).toHaveValue('override')
})

test('turning the blend dial compares the modes and applies one on release', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Per-function blend modes/)
  await run(page)
  await expect(output(page)).toContainText('⇒ [37.5, "cached", "computed:other"]')
  await page.getByRole('button', { name: 'Program graph' }).click()
  const dial = page.getByRole('slider', { name: 'blend mode dial of total' })
  const chip = page.getByRole('button', { name: 'blend mode of total' })
  await expect(dial).toHaveAttribute('aria-valuetext', 'chain')

  // Press and move toward fallback (lower right): the dial shows what each mode returns.
  const c = await center(dial)
  await page.mouse.move(c.x, c.y)
  await page.mouse.down()
  await page.mouse.move(c.x + 40, c.y + 40, { steps: 6 })
  const mode = (name: string) => page.locator(`[data-mode="${name}"]`)
  await expect(mode('chain')).toContainText('⇒ [37.5, "cached", "computed:other"]')
  await expect(mode('fallback')).toContainText('⇒ [30, "cached", "computed:other"]')
  await expect(mode('override')).toContainText('✕ operator * needs two numbers')
  await expect(page.getByText('previewing blend mode: release to apply')).toBeVisible()
  await page.mouse.up()
  await expect(dial).toHaveAttribute('aria-valuetext', 'fallback')
  await expect(chip).toHaveText('total: fallback ▾')
  await expect(output(page)).toContainText('⇒ [30, "cached", "computed:other"]')

  // Esc during a turn changes nothing.
  await page.mouse.move(c.x, c.y)
  await page.mouse.down()
  await page.mouse.move(c.x - 40, c.y + 40, { steps: 6 })
  await expect(mode('override')).toHaveCSS('border-color', 'rgb(0, 216, 255)')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(dial).toHaveAttribute('aria-valuetext', 'fallback')

  // Arrow keys turn it a detent at a time; double-click goes back to the stack's mode.
  await page.keyboard.press('ArrowLeft')
  await expect(chip).toHaveText('total: collect ▾')
  await dial.dblclick()
  await expect(dial).toHaveAttribute('aria-valuetext', 'override')
  await expect(page.getByLabel('blend mode for total')).toHaveValue('')
})

/** Screen point on a patch cord of the program graph, `at` along its length (cords are curves). */
function cordPoint(page: Page, id: string, at = 0.5) {
  return page.locator(`[data-cord="${id}"]`).evaluate((path: SVGPathElement, at) => {
    const p = path.getPointAtLength(path.getTotalLength() * at)
    const m = path.getScreenCTM()!
    return { x: p.x * m.a + m.e, y: p.y * m.d + m.f }
  }, at)
}

async function center(locator: Locator) {
  const box = (await locator.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('dragging a patch cord re-plugs the call in the code, and undo puts it back', async ({ page }) => {
  await openEditor(page)
  await run(page)
  await expect(output(page)).toContainText('[INFO] factorial(5)')
  await page.getByRole('button', { name: 'Program graph' }).click()
  await page.getByText('Main Expression').click() // the (hidden) editor shows main

  // main calls factorial, which debug answers: plug the cord into core's definition.
  const start = await cordPoint(page, 'main->debug.factorial', 0.4)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  const target = await center(page.getByRole('button', { name: 'core.factorial', exact: true }))
  await page.mouse.move(target.x, target.y, { steps: 8 })
  await expect(page.getByText("core's definition, whatever the layers above define")).toBeVisible()
  await page.mouse.up()

  await expect(page.getByText('✓ main: factorial → core.factorial')).toBeVisible()
  await expect.poll(() => editorCode(page)).toMatch(/\ncore\.factorial\(5\)$/)
  // It re-ran: debug only sees the recursive calls now.
  await expect(output(page)).not.toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('[INFO] factorial(4)')
  await expect(output(page)).toContainText('⇒ 120')

  await page.getByRole('button', { name: 'undo', exact: true }).click()
  await expect.poll(() => editorCode(page)).toMatch(/\nfactorial\(5\)$/)
  await expect(output(page)).toContainText('[INFO] factorial(5)')
  await expect(page.getByRole('button', { name: 'undo', exact: true })).toHaveCount(0)
})

test('a node radial menu wraps a definition in a layer, hides a layer, and works by flick and keys', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }) // nodes move at once when the layout changes
  await openEditor(page)
  await run(page)
  await expect(output(page)).toContainText('[INFO] factorial(5)')
  await page.getByRole('button', { name: 'Program graph' }).click()
  const node = (name: string) => page.getByRole('button', { name, exact: true })
  const menu = (name: string) => page.getByRole('menu', { name: `${name} actions` })
  const action = (name: string, label: string) => menu(name).getByRole('menuitem', { name: label, exact: true })

  // Right-click, then click an action: wrap debug.factorial, the definition that answers factorial.
  await node('debug.factorial').click({ button: 'right' })
  await action('debug.factorial', 'wrap in a layer').hover()
  await expect(menu('debug.factorial').getByRole('status')).toContainText('add a layer above debug')
  await action('debug.factorial', 'wrap in a layer').click()
  await expect(menu('debug.factorial')).toHaveCount(0)
  await expect(page.getByText('✓ wrapped debug.factorial in wrap_factorial')).toBeVisible()
  await expect(node('wrap_factorial.factorial')).toBeVisible()
  await expect(layerCard(page, 'wrap_factorial')).toContainText('impure') // it calls debug, an impure layer
  await expect(output(page)).toContainText('⇒ 120')
  await expect(output(page)).toContainText('[INFO] factorial(5)') // it does the same until edited
  await page.getByRole('button', { name: 'undo', exact: true }).click()
  await expect(node('wrap_factorial.factorial')).toHaveCount(0)
  await expect(layerCard(page, 'wrap_factorial')).toHaveCount(0)

  // An action that doesn't apply stays in place and says why; Esc closes the menu only.
  await node('core.factorial').click() // focus
  await node('core.factorial').click({ button: 'right' })
  await expect(action('core.factorial', 'wrap in a layer')).toHaveAttribute('aria-disabled', 'true')
  await action('core.factorial', 'wrap in a layer').hover()
  await expect(menu('core.factorial').getByRole('status')).toContainText('debug.factorial answers calls to factorial: wrap that one')
  await action('core.factorial', 'wrap in a layer').click({ force: true }) // aria-disabled: Playwright would wait for it
  await expect(menu('core.factorial')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu('core.factorial')).toHaveCount(0)
  await expect(node('core.factorial')).toHaveAttribute('aria-pressed', 'true') // still focused

  // Flick: press the right button, move toward an action (up-left: hide row) and release.
  const box = (await node('debug.factorial').boundingBox())!
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(c.x, c.y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(c.x - 70, c.y - 40, { steps: 4 })
  await page.mouse.up({ button: 'right' })
  await expect(page.getByRole('button', { name: 'debug', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: 'debug', exact: true }).click() // show the row again

  // Hide the layer itself: the program re-runs without it; undo turns it back on.
  await node('debug.factorial').click({ button: 'right' })
  await action('debug.factorial', 'hide debug').click()
  await expect(page.getByText('✓ hid debug')).toBeVisible()
  await expect(output(page)).not.toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('⇒ 120')
  await page.getByRole('button', { name: 'undo', exact: true }).click()
  await expect(output(page)).toContainText('[INFO] factorial(5)')

  // Blend mode opens the column's mode menu, with each mode's result.
  await node('debug.factorial').click({ button: 'right' })
  await action('debug.factorial', 'blend mode').click()
  await expect(page.getByRole('menuitem', { name: /^Chain/ })).toContainText(/[⇒✕] /)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: /^Chain/ })).toHaveCount(0)

  // Keys: Shift+F10 opens it on the focused node, arrows go around, Enter chooses.
  await node('core.factorial').focus()
  await page.keyboard.press('Shift+F10')
  await expect(action('core.factorial', 'unfocus')).toBeFocused() // it is focused since the Esc check
  await page.keyboard.press('ArrowRight')
  await expect(action('core.factorial', 'open code')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Program graph' })).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => editorCode(page)).toContain(CORE_FACTORIAL) // core's code, not debug's
})

test('a patch cord with nowhere to go says how to give it somewhere', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }) // nodes move at once when the layout changes
  await openEditor(page)
  await openExample(page, /^Factorial with pattern matching/)
  await page.getByRole('button', { name: 'Program graph' }).click()

  // Only core defines factorial, and no layer above it is active.
  const start = await cordPoint(page, 'main->core.factorial')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 40, start.y + 60, { steps: 5 })
  await expect(page.getByText(/^Only core defines factorial: .* Enable a layer above core/)).toBeVisible()
  await page.mouse.up()
  await expect(page.getByText(/^✓/)).toHaveCount(0)

  // Enable debug and use its socket: now the cord has two definitions to choose from.
  await layerCard(page, 'debug').locator('button[title="Enable layer"]').click()
  await page.getByRole('button', { name: 'add debug.factorial' }).click()
  await expect(page.getByText('✓ added debug.factorial')).toBeVisible()
  const from = await cordPoint(page, 'main->debug.factorial', 0.4)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const target = await center(page.getByRole('button', { name: 'core.factorial', exact: true }))
  await page.mouse.move(target.x, target.y, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByText('✓ main: factorial → core.factorial')).toBeVisible()
})

test('clicking a patch cord offers where to plug it, and an empty socket adds a definition', async ({ page }) => {
  await openEditor(page)
  await run(page)
  await page.getByRole('button', { name: 'Program graph' }).click()

  // core.factorial recurses through the stack, so debug logs every step: keep the recursion in core.
  const cord = await cordPoint(page, 'core.factorial->debug.factorial')
  await page.mouse.click(cord.x, cord.y)
  const menu = page.getByRole('menu', { name: 'Re-patch' })
  await expect(menu).toContainText('core.factorial → factorial() · re-patch to')
  await menu.getByRole('menuitem', { name: /^core\.factorial .*it would call itself/ }).click()
  await expect(page.getByText('✓ core.factorial: factorial → core.factorial')).toBeVisible()
  await expect(output(page)).not.toContainText('[INFO] factorial(4)')
  await expect(output(page)).toContainText('[INFO] factorial(5)')
  await expect(output(page)).toContainText('⇒ 120')
  await layerCard(page, 'core').click()
  await expect.poll(() => editorCode(page)).toContain('n * core.factorial(n - 1)')

  // debug doesn't define page(): its socket in the page column adds a pass-through to ui's.
  await page.getByRole('button', { name: 'add debug.page' }).click()
  await expect(page.getByRole('button', { name: 'debug.page', exact: true })).toBeVisible()
  await expect(page.getByText('✓ added debug.page')).toBeVisible()
  await layerCard(page, 'debug').click()
  await expect.poll(() => editorCode(page)).toContain('\n\nfn page(model) = ui.page(model)\n')
})

test('the calculator app computes from key messages', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Interactive Calculator/)
  await run(page)

  for (const key of ['7', '×', '6', '=']) {
    await page.getByRole('button', { name: key, exact: true }).click()
  }
  await expect(model(page)).toHaveText('{display: "42"}')
})

test('layers add panels and persistence to the todo app', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Todo list/)
  await run(page)
  // blend: {page: collect} — the stats layer contributes its own panel.
  await expect(page.getByText('Stats', { exact: true })).toBeVisible()

  // Each keystroke is a message; the history shows one entry for the input.
  await page.getByPlaceholder('What needs doing?').pressSequentially('milk')
  await expect(messages(page).locator('li')).toHaveText(['init', '{draft: "milk"}'])
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('button', { name: '☐ milk' })).toBeVisible()
  await expect(page.getByPlaceholder('What needs doing?')).toHaveValue('')
  await page.getByRole('button', { name: '☐ milk' }).click()
  await expect(output(page)).toContainText('1 items, 1 done')

  // The persist layer restored the model: Restart (init) brings the item back.
  await page.getByRole('button', { name: 'Restart' }).click()
  await expect(page.getByRole('button', { name: '☑ milk' })).toBeVisible()
})

test('a leftover onclick string explains the new model', async ({ page }) => {
  await openEditor(page)
  await page.getByText('Main Expression').click()
  await setCode(page, 'button({label: "x", onclick: "f()"})')
  await run(page)
  await expect(output(page)).toContainText('onclick code strings were removed')
})

test('comments survive opening and saving a file', async ({ page }) => {
  const source = `# My title
#   aligned:  text

@layers [core, fx]

# About core
@layer core {
    # inside
    fn f() = 1
}

# About fx
@layer fx {
    fn f() = 2
}

# About main
f()`
  const save = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as .layer file' }).click()])
    return readFile((await download.path())!, 'utf8')
  }
  const open = async (text: string) => {
    await page.locator('input[type=file]').setInputFiles({ name: 'notes.layer', mimeType: 'text/plain', buffer: Buffer.from(text) })
    await expect(page.getByText(/^Opened notes/)).toBeVisible()
  }
  await openEditor(page)
  const about = page.getByRole('group', { name: 'About this program' })
  await expect(about).toHaveCount(0)
  await open(source)
  await expect(about).toContainText('My title')
  const saved = await save()
  for (const comment of source.split('\n').filter(l => l.includes('#'))) expect(saved).toContain(comment.trim())
  expect(saved.startsWith('# My title\n#   aligned:  text\n\n@layers [core, fx]')).toBe(true)

  // Saving what was saved changes nothing.
  await open(saved)
  expect(await save()).toBe(saved)

  // The header can be edited; plain text is saved as comments.
  await about.click()
  await setCode(page, 'Another title')
  await expect(about).toContainText('Another title')
  await run(page)
  await expect(output(page)).toContainText('⇒ 2')
  expect((await save()).startsWith('# Another title\n\n@layers')).toBe(true)
})

test('the workspace survives a reload', async ({ page }) => {
  await openEditor(page)
  await openExample(page, /Interactive Calculator/)
  await expect(page.getByRole('banner')).toContainText('calculator')

  // Autosave is debounced; give it a moment before reloading.
  await page.waitForTimeout(600)
  await page.reload()
  await expect(page.getByRole('banner')).toContainText('calculator')
  await expect(layerCard(page, 'ui')).toBeVisible()
})

test('the help dialog opens and animates the blend modes', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Help' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Layer in two minutes')

  for (const mode of ['chain', 'collect', 'fallback', 'override']) {
    await dialog.getByRole('button', { name: mode, exact: true }).click()
    const img = dialog.getByRole('img', { name: `Animation of the ${mode} blend mode` })
    await expect(img).toBeVisible()
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(700)
  }
})
test('toolbar tooltips get out of the way when their menu opens', async ({ page }) => {
  await openEditor(page)

  const tooltip = (text: string) => page.getByRole('tooltip').filter({ hasText: text })

  const blend = page.getByRole('combobox', { name: 'Blend mode', exact: true })
  await blend.hover()
  await expect(tooltip('Blend mode')).toBeVisible()
  await blend.click()
  // Hovering the menu items used to bubble (through React's portal) to the
  // tooltip and reopen it on top of the first item.
  await page.getByRole('option', { name: /Override/ }).hover()
  await page.getByRole('option', { name: /Chain/ }).hover()
  await expect(tooltip('Blend mode')).toBeHidden()
  await page.getByRole('option', { name: /Chain/ }).click()
  await expect(blend).toHaveText('blend: chain')
  // …and the tooltip doesn't reappear by itself once the menu has closed.
  await page.waitForTimeout(300)
  await expect(tooltip('Blend mode')).toBeHidden()

})

// ── Pictures ─────────────────────────────────────────────────────────────────

const picture = (page: Page) => page.getByRole('region', { name: 'Picture' })
const shapes = (page: Page, n: number) => picture(page).getByRole('img', { name: `Picture of ${n} shapes` })
const time = async (page: Page) => Number((await picture(page).getByLabel('t', { exact: true }).innerText()).replace('t = ', ''))

/** The editor starts on it. */
async function openPicture(page: Page) {
  await visitEditor(page)
  await expect(picture(page)).toBeVisible()
}

/** Pause at the start: "the night is a layer" (20 letters, each with 3 echoes) over 90 stars. */
async function pauseAtStart(page: Page, count = 170) {
  await page.getByRole('button', { name: 'Pause' }).click()
  await page.getByRole('button', { name: 'Back to the start' }).click()
  await expect(shapes(page, count)).toBeVisible()
}

test('examples are grouped in a dialog, and pictures show what they draw', async ({ page }) => {
  await openEditor(page)
  await page.getByRole('button', { name: 'Examples' }).click()
  const dialog = page.getByRole('dialog', { name: 'Examples' })
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['Pictures', 'Apps', 'Combining layers', 'Language basics'])
  await expect(dialog.getByRole('region', { name: 'Pictures' }).locator('canvas')).toHaveCount(6)
  await expect(dialog.getByRole('region', { name: 'Apps' }).getByRole('button', { name: /^Todo list/ })).toBeVisible()

  await dialog.getByRole('button', { name: 'Spiral' }).click()
  await expect(dialog).toBeHidden()
  await expect(shapes(page, 300)).toBeVisible()
  // Another kind of result brings the output and the resolution panel back.
  await openExample(page, /^Factorial/)
  await expect(picture(page)).toHaveCount(0)
  await expect(page.getByText('Who answers each call?')).toBeVisible()
})

test('a picture plays when opened, and its layers switch from the stack, the buttons and the keys', async ({ page }) => {
  await openPicture(page)
  await expect.poll(() => time(page)).toBeGreaterThan(0.3)
  await pauseAtStart(page)

  await page.getByRole('button', { name: 'Switch echo' }).click()
  await expect(shapes(page, 110)).toBeVisible()
  await expect(layerCard(page, 'echo')).toContainText('Hidden')

  await shapes(page, 110).click()
  await page.keyboard.press('6') // stars
  await expect(shapes(page, 20)).toBeVisible()
  await page.keyboard.press('6')
  await page.keyboard.press('3') // echo
  await expect(shapes(page, 170)).toBeVisible()
})

test('a condition on t turns a layer on as the picture plays', async ({ page }) => {
  await openPicture(page)
  await pauseAtStart(page)
  await expect(layerCard(page, 'glitch')).toContainText('Off: the condition is false')
  await page.getByRole('slider', { name: 'Time' }).focus()
  await page.keyboard.press('End') // t = 16: 16 % 8 is 0
  await expect(layerCard(page, 'glitch')).toContainText('Off: the condition is false')
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft') // t = 15.5
  await expect(layerCard(page, 'glitch')).toContainText('Active: the condition holds')
  // The stage sets t: it is not among the variables to set by hand.
  await expect(page.getByRole('group', { name: 'Condition variables' })).toHaveCount(0)
})

test('a picture keeps playing while the code is broken, and follows the edit once it runs', async ({ page }) => {
  await openPicture(page)
  await layerCard(page, 'stars').click()
  await setCode(page, 'fn paint(t) = [')
  await expect(picture(page)).toContainText('parser error')
  const before = await time(page)
  await expect.poll(() => time(page)).not.toBe(before)

  await setCode(page, 'fn paint(t) = [circle({size: 100})]')
  await expect(picture(page)).not.toContainText('error')
  await pauseAtStart(page, 81) // the circle instead of the stars
})

test('hovering a layer’s eye previews the picture without it', async ({ page }) => {
  await openPicture(page)
  await pauseAtStart(page)
  await layerCard(page, 'stars').getByTitle('Disable layer').hover()
  await expect(picture(page)).toContainText('preview without stars')
  await expect(shapes(page, 80)).toBeVisible()
  await page.mouse.move(700, 600)
  await expect(shapes(page, 170)).toBeVisible()
})

test('a picture that becomes another result goes back to the output panel', async ({ page }) => {
  await openPicture(page)
  await page.getByText('Main Expression').click()
  await setCode(page, 'length(picture(0))')
  await expect(output(page)).toContainText('⇒ 170')
  await expect(picture(page)).toHaveCount(0)
})

// ── Export as a web page ─────────────────────────────────────────────────────

/** Export the current project and open the file from the disk, without a network. */
async function openExported(page: Page, testInfo: TestInfo) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export as a web page' }).click()])
  const file = testInfo.outputPath(download.suggestedFilename())
  await download.saveAs(file)
  await expect(page.getByText(`Exported ${download.suggestedFilename()}.`)).toBeVisible()
  const exported = await page.context().newPage()
  await page.context().setOffline(true)
  await exported.goto(pathToFileURL(file).href)
  return exported
}

/** Changes from one moment to the next while a picture plays. */
const pixels = (page: Page) => page.locator('canvas').evaluate((c: HTMLCanvasElement) => c.toDataURL())

test('an exported picture plays without the editor, and the keys switch its layers', async ({ page }, testInfo) => {
  await visitEditor(page)
  await expect(page.getByRole('img', { name: /Picture of/ })).toBeVisible()
  const picture = await openExported(page, testInfo)
  await expect(picture).toHaveTitle('scene_lyrics')
  await expect(picture.getByRole('img', { name: /Picture of/ })).toBeVisible()
  const before = await pixels(picture)
  await expect.poll(() => pixels(picture)).not.toBe(before)

  // Space pauses, also after a click on a control.
  const stars = picture.getByRole('button', { name: 'Switch stars' })
  await stars.click()
  await expect(stars).toHaveAttribute('aria-pressed', 'false')
  await picture.keyboard.press(' ')
  await expect(picture.getByRole('button', { name: 'Play' })).toBeVisible()
  await expect(stars).toHaveAttribute('aria-pressed', 'false')
  const paused = await pixels(picture)

  // A layer switches while it is paused, also one that was hidden in the editor.
  await picture.keyboard.press('7')
  await expect(picture.getByRole('button', { name: 'Switch kaleidoscope' })).toHaveAttribute('aria-pressed', 'true')
  expect(await pixels(picture)).not.toBe(paused)
  await picture.keyboard.press('7')
  expect(await pixels(picture)).toBe(paused)

  // The controls hide when the pointer rests, and come back when it moves.
  const bar = picture.locator('.bar')
  await expect(bar).toHaveCSS('opacity', '0')
  await picture.mouse.move(300, 300)
  await expect(bar).toHaveCSS('opacity', '1')
})

test('an exported picture keeps playing when a layer cannot be switched on', async ({ page }, testInfo) => {
  await openPicture(page)
  await page.getByRole('button', { name: 'Examples' }).click()
  await page.getByRole('dialog', { name: 'Examples' }).getByRole('button', { name: 'Spiral' }).click()
  await layerCard(page, 'squares').click()
  await setCode(page, 'fn effect(shapes, t) = [nth(shapes, 100000)]')
  const picture = await openExported(page, testInfo)
  const squares = picture.getByRole('button', { name: 'Switch squares' })
  await squares.click()
  await expect(picture.getByRole('status')).toContainText('squares stays off: squares:1:')
  await expect(squares).toHaveAttribute('aria-pressed', 'false')
  const before = await pixels(picture)
  await expect.poll(() => pixels(picture)).not.toBe(before)
})

test('an exported app keeps its model between visits, until it starts again', async ({ page }, testInfo) => {
  await visitEditor(page)
  await openExample(page, /^Todo list/)
  const app = await openExported(page, testInfo)
  const draft = app.getByPlaceholder('What needs doing?')
  await draft.pressSequentially('milk')
  await expect(draft).toBeFocused() // each letter is a message, and draws the view again
  await app.getByRole('button', { name: 'Add' }).click()
  await expect(draft).toHaveValue('')
  await app.getByRole('button', { name: '☐ milk' }).click()
  await expect(app.getByText('1 items, 1 done')).toBeVisible()

  await app.reload()
  await expect(app.getByRole('button', { name: '☑ milk' })).toBeVisible()
  app.once('dialog', dialog => void dialog.accept())
  await app.getByRole('button', { name: 'Start again' }).click()
  await expect(app.getByText('0 items, 0 done')).toBeVisible()
  await expect(app.getByRole('button', { name: 'Start again' })).toBeHidden()
})

test('an exported xy_pad follows a drag and the arrow keys', async ({ page }, testInfo) => {
  await visitEditor(page)
  await openExample(page, /^Rectangle/)
  const app = await openExported(page, testInfo)
  const pad = app.getByRole('slider', { name: 'Size' })
  const box = (await pad.boundingBox())!
  await pad.hover()
  await app.mouse.down()
  await app.mouse.move(box.x + box.width - 1, box.y + 40, { steps: 5 })
  await app.mouse.move(box.x + box.width - 1, box.y + 1, { steps: 5 })
  await app.mouse.up()
  await expect(app.getByText('10 × 10: area 100, perimeter 40')).toBeVisible()
  await app.keyboard.press('ArrowLeft')
  await expect(app.getByText('9 × 10: area 90, perimeter 38')).toBeVisible()
  await expect(pad).toHaveAttribute('aria-valuetext', 'width 9, height 10')
})

test('exporting a plain program shows its logs and result; one with errors is not exported', async ({ page }, testInfo) => {
  await openEditor(page)
  await setCode(page, 'fn factorial(n) = nope(n)')
  await page.getByRole('button', { name: 'Export as a web page' }).click()
  await expect(page.getByText("Not exported, the program has errors: core:1:19 undefined name 'nope'")).toBeVisible()

  // Text that would end a script element stays text.
  await setCode(page, `${CORE_FACTORIAL}\n\n# </script><!-- <script>`)
  const result = await openExported(page, testInfo)
  await expect(result.locator('main')).toContainText('[INFO] factorial(5)')
  await expect(result.locator('.result')).toHaveText('120')
})

test('layer export makes the same page on the command line', async ({ page }, testInfo) => {
  test.skip(!!process.env.E2E_BASE_URL, 'tests this repository, not the deployed site')
  const command = testInfo.outputPath('layer')
  execFileSync('go', ['build', '-o', command, './cmd/layer'], { cwd: '../../layer-go' })
  const open = async (example: string, ...options: string[]) => {
    const file = testInfo.outputPath('page.html')
    execFileSync(command, ['export', ...options, '-o', file, example.endsWith('.layer') ? example : `../../examples/${example}.layer`])
    await page.goto(pathToFileURL(file).href)
  }

  await open('scene_song')
  await expect(page).toHaveTitle('scene_song')
  await expect(page.getByRole('img', { name: /Picture of/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Switch mirror' })).toHaveAttribute('aria-pressed', 'false')

  await open('app_counter')
  await page.getByRole('button', { name: '+', exact: true }).click()
  await expect(page.getByRole('main')).toContainText('Count: 1')

  // Variables: the given one, else the default.
  await open('conditional_shipping', '-D', 'weight=12')
  await expect(page.getByRole('main')).toContainText(/^12 kg over \d+ km: /)
  await open('conditional_shipping')
  await expect(page.getByRole('main')).toContainText(/^(?!12 )\d+ kg over \d+ km: /)

  // Without @layers, every layer is active; a layer may have two blocks.
  const program = testInfo.outputPath('all.layer')
  await writeFile(program, '@layer core { fn f(x) = x + 1 }\n@layer top { fn f(x) = core.f(x) * g(x) }\n@layer top { fn g(x) = 10 }\nf(1)')
  await open(program)
  await expect(page.getByRole('main')).toHaveText('20')
})

// ── The player in another app ────────────────────────────────────────────────

test('another app shows a picture with its own data and clock', async ({ page }) => {
  await build({ configFile: 'vite.embed.config.ts', logLevel: 'warn' })
  const files: Record<string, { path: string } | { body: string; contentType: string }> = {
    'index.html': { contentType: 'text/html', body: '<!DOCTYPE html><div id="box" style="position: relative; width: 800px; height: 450px"></div>' },
    'layer-player.js': { path: 'dist-player/layer-player.js' },
    'layer.wasm.gz': { path: 'dist-player/layer.wasm.gz' },
    'song.layer': { path: '../../examples/scene_song.layer' },
  }
  await page.route('**/embed/*', route => route.fulfill(files[route.request().url().split('/').pop()!]))
  await page.goto('./embed/index.html')

  await page.evaluate(async () => {
    const url = new URL('layer-player.js', location.href).href
    const { startLayer, playPicture } = await import(url)
    await startLayer(await (await fetch('layer.wasm.gz')).arrayBuffer())
    const app = { now: 5, problems: [] as string[], picture: null as unknown }
    app.picture = playPicture(document.getElementById('box')!, await (await fetch('song.layer')).text(), {
      // Text that would be code in a Layer string; a name the picture has no function for.
      data: { lines: [{ start: 1, end: 9, text: 'a{b}"' }], background: { hue: 0, sat: 100, light: 50 }, nothing: 1 },
      time: () => app.now,
      onProblem: (problem: string) => app.problems.push(problem),
    })
    Object.assign(window, { app })
  })
  const canvas = page.locator('#box canvas')
  const corner = () => canvas.evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(0, 0, 1, 1).data])
  await expect(canvas).toHaveAccessibleName(`Picture of ${70 + 48 + 5} shapes`)
  expect(await corner()).toEqual([255, 0, 0, 255])

  // Its clock decides the time, in both directions.
  await page.evaluate('app.now = 20')
  await expect(canvas).toHaveAccessibleName('Picture of 70 shapes')
  await page.evaluate('app.now = 2')
  await expect(canvas).toHaveAccessibleName('Picture of 123 shapes')

  // No lines is not the picture's own samples; what isn't given is.
  await page.evaluate('app.picture.update({ lines: [] })')
  await expect(canvas).toHaveAccessibleName('Picture of 70 shapes')
  await expect.poll(corner).not.toEqual([255, 0, 0, 255])
  expect(await page.evaluate('app.problems')).toEqual([])

  // Data that doesn't fit says so, and the last picture stays.
  await page.evaluate('app.picture.update({ lines: 3 })')
  await expect.poll(() => page.evaluate('app.problems.length')).toBe(1)
  await expect(canvas).toHaveAccessibleName('Picture of 70 shapes')

  await page.evaluate('app.picture.stop()')
  await expect(page.locator('#box')).toBeEmpty()
})
