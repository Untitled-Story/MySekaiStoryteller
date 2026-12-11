import {
  parseRichText,
  tokenizeRichText,
  type RichTextSpan,
  type RichTextTag,
  type RichTextToken
} from '@/story/richTextMarkup'

export type { RichTextTag }

export type RichTextEdit = {
  value: string
  selectionStart: number
  selectionEnd: number
}

type Wrapper = {
  tag: RichTextTag
  openStart: number
  openEnd: number
}

type SelectionBias = 'start' | 'end'

/** Tags that wrap exactly `[start, end)`, innermost first, plus the content left after peeling. */
function findWrappers(
  tokens: readonly RichTextToken[],
  start: number,
  end: number
): { wrappers: Wrapper[]; contentStart: number; contentEnd: number } {
  const inside: Wrapper[] = []
  let contentStart: number = start
  let contentEnd: number = end

  for (;;) {
    const open: RichTextToken | undefined = tokens.find(
      (token: RichTextToken): boolean => token.kind === 'open' && token.start === contentStart
    )
    if (open?.kind !== 'open' || open.match < 0) break
    const close: RichTextToken = tokens[open.match]
    if (close.end !== contentEnd) break
    inside.push({ tag: open.tag, openStart: open.start, openEnd: open.end })
    contentStart = open.end
    contentEnd = close.start
  }

  const outside: Wrapper[] = []
  let before: number = start
  let after: number = end
  for (;;) {
    const open: RichTextToken | undefined = tokens.find(
      (token: RichTextToken): boolean => token.kind === 'open' && token.end === before
    )
    if (open?.kind !== 'open' || open.match < 0) break
    const close: RichTextToken = tokens[open.match]
    if (close.start !== after) break
    outside.push({ tag: open.tag, openStart: open.start, openEnd: open.end })
    before = open.start
    after = close.end
  }

  return { wrappers: [...inside.reverse(), ...outside], contentStart, contentEnd }
}

/**
 * Wraps the selection in `[tag=tagValue]..[/tag]`. When the selection is already wrapped by this
 * tag (inside or directly around it, even with other kinds of tags in between) that tag's value is
 * replaced instead of nesting another pair, so applying repeatedly, for example while dragging a
 * colour picker, never grows the markup. An empty selection inserts an empty pair and puts the
 * caret between the tags.
 */
export function applyRichTextTag(
  value: string,
  start: number,
  end: number,
  tag: RichTextTag,
  tagValue: string
): RichTextEdit {
  const open: string = `[${tag}=${tagValue}]`
  const {
    wrappers,
    contentStart,
    contentEnd
  }: { wrappers: Wrapper[]; contentStart: number; contentEnd: number } = findWrappers(
    tokenizeRichText(value),
    start,
    end
  )
  const existing: Wrapper | undefined = wrappers.find(
    (wrapper: Wrapper): boolean => wrapper.tag === tag
  )

  if (existing) {
    const delta: number = open.length - (existing.openEnd - existing.openStart)
    return {
      value: value.slice(0, existing.openStart) + open + value.slice(existing.openEnd),
      selectionStart: contentStart + delta,
      selectionEnd: contentEnd + delta
    }
  }

  const selected: string = value.slice(start, end)
  return {
    value: value.slice(0, start) + open + selected + `[/${tag}]` + value.slice(end),
    selectionStart: start + open.length,
    selectionEnd: start + open.length + selected.length
  }
}

/** Number of plain characters that come before the raw offset `index`. */
function plainOffsetAt(tokens: readonly RichTextToken[], index: number): number {
  let plain: number = 0
  for (const token of tokens) {
    if (token.kind !== 'text' || token.start >= index) continue
    if (token.end <= index) plain += token.text.length
    else if (token.text.length === token.end - token.start) plain += index - token.start
  }
  return plain
}

/**
 * Raw offset of the plain character `plain`: before that character for `start`, after the
 * previous character (so before any tags that follow it) for `end`.
 */
function rawOffsetAtPlain(
  tokens: readonly RichTextToken[],
  plain: number,
  bias: SelectionBias,
  length: number
): number {
  const effectiveBias: SelectionBias = plain === 0 ? 'start' : bias
  let count: number = 0
  for (const token of tokens) {
    if (token.kind !== 'text') continue
    const verbatim: boolean = token.text.length === token.end - token.start
    if (effectiveBias === 'start' && plain < count + token.text.length) {
      return token.start + (verbatim ? plain - count : 0)
    }
    if (effectiveBias === 'end' && plain <= count + token.text.length) {
      return verbatim ? token.start + (plain - count) : token.end
    }
    count += token.text.length
  }
  return length
}

function escapeText(text: string): string {
  return text.replace(/\[/g, '\\[')
}

/** Writes spans back as markup: colour wraps runs of equal colour, size wraps each run. */
function serializeSpans(spans: readonly RichTextSpan[]): string {
  let output: string = ''
  let openColor: string | undefined
  for (const span of spans) {
    if (openColor !== undefined && span.color !== openColor) {
      output += '[/color]'
      openColor = undefined
    }
    if (span.color !== undefined && openColor === undefined) {
      output += `[color=${span.color}]`
      openColor = span.color
    }
    const text: string = escapeText(span.text)
    output += span.size === undefined ? text : `[size=${span.size}]${text}[/size]`
  }
  if (openColor !== undefined) output += '[/color]'
  return output
}

/** Applies `restyle` to the part of every span inside the plain range and merges equal neighbours. */
function restyleSpans(
  spans: readonly RichTextSpan[],
  plainStart: number,
  plainEnd: number,
  restyle: (span: RichTextSpan) => RichTextSpan
): RichTextSpan[] {
  const result: RichTextSpan[] = []
  const push = (span: RichTextSpan): void => {
    const previous: RichTextSpan | undefined = result[result.length - 1]
    if (previous && previous.color === span.color && previous.size === span.size) {
      previous.text += span.text
    } else if (span.text) {
      result.push({ ...span })
    }
  }

  let offset: number = 0
  for (const span of spans) {
    const spanEnd: number = offset + span.text.length
    const from: number = Math.max(plainStart, offset) - offset
    const to: number = Math.min(plainEnd, spanEnd) - offset
    if (to <= from) {
      push(span)
    } else {
      push({ ...span, text: span.text.slice(0, from) })
      push(restyle({ ...span, text: span.text.slice(from, to) }))
      push({ ...span, text: span.text.slice(to) })
    }
    offset = spanEnd
  }
  return result
}

/** Widens `[start, end)` to whole tags and to every tag pair that overlaps it. */
function expandToWholeWrappers(
  tokens: readonly RichTextToken[],
  length: number,
  start: number,
  end: number
): { start: number; end: number } {
  let regionStart: number = start
  let regionEnd: number = end
  for (let changed: boolean = true; changed; ) {
    changed = false
    for (const token of tokens) {
      if (token.kind === 'text') continue
      // An open tag covers everything up to its close tag, or to the end when it is never closed.
      const tokenEnd: number =
        token.kind === 'open' ? (token.match >= 0 ? tokens[token.match].end : length) : token.end
      if (tokenEnd <= regionStart || token.start >= regionEnd) continue
      if (token.start < regionStart) {
        regionStart = token.start
        changed = true
      }
      if (tokenEnd > regionEnd) {
        regionEnd = tokenEnd
        changed = true
      }
    }
  }
  return { start: regionStart, end: regionEnd }
}

/**
 * Removes colour and size from the selected text only. Tag pairs that cross the selection are
 * rewritten, so text outside the selection keeps its formatting and no orphan tags are left.
 */
export function clearRichTextTags(value: string, start: number, end: number): RichTextEdit {
  const region: { start: number; end: number } = expandToWholeWrappers(
    tokenizeRichText(value),
    value.length,
    start,
    end
  )
  const inner: string = value.slice(region.start, region.end)
  const innerTokens: RichTextToken[] = tokenizeRichText(inner)
  const plainStart: number = plainOffsetAt(innerTokens, start - region.start)
  const plainEnd: number = plainOffsetAt(innerTokens, end - region.start)

  const rewritten: string = serializeSpans(
    restyleSpans(
      parseRichText(inner),
      plainStart,
      plainEnd,
      (span: RichTextSpan): RichTextSpan => ({ text: span.text })
    )
  )
  const rewrittenTokens: RichTextToken[] = tokenizeRichText(rewritten)

  return {
    value: value.slice(0, region.start) + rewritten + value.slice(region.end),
    selectionStart:
      region.start + rawOffsetAtPlain(rewrittenTokens, plainStart, 'start', rewritten.length),
    selectionEnd:
      region.start + rawOffsetAtPlain(rewrittenTokens, plainEnd, 'end', rewritten.length)
  }
}

/** True when clearing would change something: the selection holds tags or formatted text. */
export function canClearRichTextFormatting(value: string, start: number, end: number): boolean {
  if (start >= end) return false
  const tokens: RichTextToken[] = tokenizeRichText(value)
  if (
    tokens.some(
      (token: RichTextToken): boolean =>
        token.kind !== 'text' && token.start < end && token.end > start
    )
  ) {
    return true
  }

  const plainStart: number = plainOffsetAt(tokens, start)
  const plainEnd: number = plainOffsetAt(tokens, end)
  let offset: number = 0
  for (const span of parseRichText(value)) {
    const spanEnd: number = offset + span.text.length
    const overlaps: boolean = spanEnd > plainStart && offset < plainEnd
    if (overlaps && (span.color !== undefined || span.size !== undefined)) return true
    offset = spanEnd
  }
  return false
}
