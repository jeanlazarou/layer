import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

// Each test starts from a fresh browser context, so the editor shows the
// default project (debug wrapping core.factorial) and localStorage is empty.

/** Open the editor and wait for the interpreter-backed UI and Monaco. */
async function openEditor(page: Page) {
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
  await page.getByRole('menuitem', { name: title }).click()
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

  const examples = page.getByRole('button', { name: 'Examples' })
  await examples.hover()
  await expect(tooltip('Examples')).toBeVisible()
  await examples.click()
  await expect(page.getByText('Opening an example replaces the current project.')).toBeVisible()
  await expect(tooltip('Examples')).toBeHidden()
})
