/**
 * A reader for the small Markdown subset the agreement uses: headings, paragraphs, bullet and
 * numbered lists, links, inline code and bold. It produces data, not HTML, so the text is never
 * interpreted as markup.
 */
export type InlinePart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'link'; text: string; url: string }

export type AgreementBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; parts: InlinePart[] }
  | { kind: 'paragraph'; parts: InlinePart[] }
  | { kind: 'list'; ordered: boolean; items: InlinePart[][] }

const INLINE_PATTERN: RegExp = /\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g
const HEADING_PATTERN: RegExp = /^(#{1,3})\s+(.*)$/
const BULLET_PATTERN: RegExp = /^[-*]\s+(.*)$/
const NUMBERED_PATTERN: RegExp = /^\d+\.\s+(.*)$/

export function parseInline(source: string): InlinePart[] {
  const parts: InlinePart[] = []
  let cursor: number = 0
  for (const match of source.matchAll(INLINE_PATTERN)) {
    const start: number = match.index
    if (start > cursor) parts.push({ kind: 'text', text: source.slice(cursor, start) })
    if (match[1] !== undefined && match[2] !== undefined) {
      // Link text may itself be code, as in [`LICENSE`](LICENSE).
      parts.push({ kind: 'link', text: match[1].replaceAll('`', ''), url: match[2] })
    } else if (match[3] !== undefined) {
      parts.push({ kind: 'code', text: match[3] })
    } else if (match[4] !== undefined) {
      parts.push({ kind: 'bold', text: match[4] })
    }
    cursor = start + match[0].length
  }
  if (cursor < source.length) parts.push({ kind: 'text', text: source.slice(cursor) })
  return parts
}

export function parseAgreementBlocks(markdown: string): AgreementBlock[] {
  const blocks: AgreementBlock[] = []
  let paragraph: string[] = []
  let list: { ordered: boolean; items: InlinePart[][] } | null = null

  function flushParagraph(): void {
    if (paragraph.length === 0) return
    blocks.push({ kind: 'paragraph', parts: parseInline(paragraph.join(' ')) })
    paragraph = []
  }

  function flushList(): void {
    if (list === null) return
    blocks.push({ kind: 'list', ordered: list.ordered, items: list.items })
    list = null
  }

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line: string = rawLine.trim()
    const heading: RegExpMatchArray | null = HEADING_PATTERN.exec(line)
    const bullet: RegExpMatchArray | null = BULLET_PATTERN.exec(line)
    const numbered: RegExpMatchArray | null = NUMBERED_PATTERN.exec(line)

    if (line === '') {
      flushParagraph()
      flushList()
    } else if (heading) {
      flushParagraph()
      flushList()
      blocks.push({
        kind: 'heading',
        level: heading[1].length as 1 | 2 | 3,
        parts: parseInline(heading[2])
      })
    } else if (bullet || numbered) {
      flushParagraph()
      const ordered: boolean = numbered !== null
      if (list !== null && list.ordered !== ordered) flushList()
      list ??= { ordered, items: [] }
      list.items.push(parseInline((bullet ?? numbered)![1]))
    } else if (list !== null) {
      // A wrapped line continues the item before it.
      const last: InlinePart[] = list.items[list.items.length - 1]
      last.push(...parseInline(` ${line}`))
    } else {
      paragraph.push(line)
    }
  }
  flushParagraph()
  flushList()
  return blocks
}
