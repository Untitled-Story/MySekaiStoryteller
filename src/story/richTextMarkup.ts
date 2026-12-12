export type RichTextSpan = {
  text: string
  /** CSS hex color such as `#f69` or `#ff6699cc`; undefined keeps the base color. */
  color?: string
  /** Multiplier of the base font size; undefined keeps the base size. */
  size?: number
}

export type RichTextTag = 'color' | 'size'

export type RichTextTextToken = {
  kind: 'text'
  /** Literal text; `\[` is already unescaped to `[`. */
  text: string
  /** Offsets into the markup this token was read from. */
  start: number
  end: number
}

export type RichTextOpenToken = {
  kind: 'open'
  tag: RichTextTag
  value: string
  start: number
  end: number
  /** Index of the matching close token, or -1 when the tag is never closed. */
  match: number
}

export type RichTextCloseToken = {
  kind: 'close'
  tag: RichTextTag
  start: number
  end: number
  /** Index of the matching open token. */
  match: number
}

export type RichTextToken = RichTextTextToken | RichTextOpenToken | RichTextCloseToken

type OpenEntry = {
  token: RichTextOpenToken
  index: number
}

const TAG_PATTERN: RegExp = /\\[[\\]|\[(color|size)=([^\][\s]+)\]|\[\/(color|size)\]/g
const COLOR_PATTERN: RegExp = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const SIZE_PATTERN: RegExp = /^(?:\d+\.?\d*|\.\d+)$/
const MIN_SIZE: number = 0.5
const MAX_SIZE: number = 3

function parseSize(value: string): number | null {
  if (!SIZE_PATTERN.test(value)) return null
  const size: number = Number(value)
  return size >= MIN_SIZE && size <= MAX_SIZE ? size : null
}

function isValidTagValue(tag: RichTextTag, value: string): boolean {
  return tag === 'color' ? COLOR_PATTERN.test(value) : parseSize(value) !== null
}

/**
 * Splits markup into text, open and close tokens. This is the single definition of what counts
 * as a tag: tags with invalid values, closing tags without an opener and any other bracket text
 * are text tokens, `\[` and `\\` are text tokens holding `[` and `\`, and matching open and close
 * tokens point at each other. Unclosed tags have `match === -1`.
 */
export function tokenizeRichText(markup: string): RichTextToken[] {
  const tokens: RichTextToken[] = []
  const openEntries: OpenEntry[] = []
  let cursor: number = 0

  const pushText = (text: string, start: number, end: number): void => {
    if (end > start) tokens.push({ kind: 'text', text, start, end })
  }

  for (const match of markup.matchAll(TAG_PATTERN)) {
    const start: number = match.index
    const end: number = start + match[0].length
    pushText(markup.slice(cursor, start), cursor, start)
    cursor = end

    if (match[0].startsWith('\\')) {
      pushText(match[0][1], start, end)
    } else if (match[1]) {
      const tag: RichTextTag = match[1] as RichTextTag
      if (isValidTagValue(tag, match[2])) {
        const token: RichTextOpenToken = {
          kind: 'open',
          tag,
          value: match[2],
          start,
          end,
          match: -1
        }
        openEntries.push({ token, index: tokens.length })
        tokens.push(token)
      } else {
        pushText(match[0], start, end)
      }
    } else {
      const tag: RichTextTag = match[3] as RichTextTag
      let position: number = openEntries.length - 1
      while (position >= 0 && openEntries[position].token.tag !== tag) position--
      if (position < 0) {
        pushText(match[0], start, end)
      } else {
        const [entry]: OpenEntry[] = openEntries.splice(position, 1)
        entry.token.match = tokens.length
        tokens.push({ kind: 'close', tag, start, end, match: entry.index })
      }
    }
  }

  pushText(markup.slice(cursor), cursor, markup.length)
  return tokens
}

/**
 * Parses `[color=#ff6699]..[/color]` and `[size=1.4]..[/size]` markup into styled spans. Unclosed
 * tags apply to the rest of the content.
 */
export function parseRichText(markup: string): RichTextSpan[] {
  const spans: RichTextSpan[] = []
  // Open tags per kind, innermost last, so the style at any point is the last entry of each.
  const colors: OpenEntry[] = []
  const sizes: OpenEntry[] = []

  tokenizeRichText(markup).forEach((token: RichTextToken, index: number): void => {
    if (token.kind === 'open') {
      ;(token.tag === 'color' ? colors : sizes).push({ token, index })
    } else if (token.kind === 'close') {
      const entries: OpenEntry[] = token.tag === 'color' ? colors : sizes
      let position: number = entries.length - 1
      while (position >= 0 && entries[position].index !== token.match) position--
      if (position >= 0) entries.splice(position, 1)
    } else {
      const color: string | undefined = colors[colors.length - 1]?.token.value
      const sizeValue: string | undefined = sizes[sizes.length - 1]?.token.value
      const size: number | undefined = sizeValue === undefined ? undefined : Number(sizeValue)
      const previous: RichTextSpan | undefined = spans[spans.length - 1]
      if (previous && previous.color === color && previous.size === size)
        previous.text += token.text
      else spans.push({ text: token.text, color, size })
    }
  })

  return spans
}

/** Escapes `[` and `\` so that text survives being written into markup unchanged. */
export function escapeRichText(text: string): string {
  return text.replace(/[[\\]/g, '\\$&')
}

/** The markup with every recognised tag removed. */
export function richTextPlainText(markup: string): string {
  return parseRichText(markup)
    .map((span: RichTextSpan): string => span.text)
    .join('')
}

/** The style that text typed at `offset` would receive. */
export function richTextStyleAt(markup: string, offset: number): Omit<RichTextSpan, 'text'> {
  // The sentinel is ordinary text, so it always lands in a span carrying the style at the end.
  const spans: RichTextSpan[] = parseRichText(`${markup.slice(0, offset)}\u0000`)
  const last: RichTextSpan = spans[spans.length - 1]
  return { color: last.color, size: last.size }
}
