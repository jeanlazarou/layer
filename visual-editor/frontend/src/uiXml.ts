// Views: the XML the ui layer renders to, parsed. Drawn by UIPreview in the
// editor and by player/view.ts in exported pages.

export interface UIComponent {
  type: string
  props: Record<string, string>
  children: (UIComponent | string)[]
}

export function parseXML(xml: string): UIComponent | null {
  const doc = new DOMParser().parseFromString(xml.trim(), 'text/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) return null

  const parseNode = (node: Element): UIComponent => {
    const props: Record<string, string> = {}
    for (const attr of Array.from(node.attributes)) props[attr.name] = attr.value
    const children: (UIComponent | string)[] = []
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        children.push(parseNode(child as Element))
      } else if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent?.trim()
        if (text) children.push(text)
      }
    }
    return { type: node.nodeName, props, children }
  }
  return parseNode(doc.documentElement)
}

/** Handlers (on_click, on_input, on_change) are rendered by the interpreter as JSON. */
export function parseHandler(raw: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (raw === undefined) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false }
  }
}

/** Two texts denote the same value of an input (so a draft like "1." is kept). */
export function sameValue(a: string, b: string, type: string | undefined): boolean {
  if (type === 'number') return a.trim() !== '' && b.trim() !== '' && Number(a) === Number(b)
  return a === b
}
