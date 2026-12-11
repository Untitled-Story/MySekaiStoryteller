import {
  escapeRichText,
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
 * Sets one tag on the selection. When the selection is exactly wrapped by that tag, and holds no
 * other pair of it, the wrapper's value is replaced, so applying repeatedly (for example while
 * dragging a colour picker) never grows the markup. Otherwise the tag pairs that overlap the
 * selection are rewritten so the new value also replaces any older value inside the selection.
 * An empty selection inserts an empty pair and puts the caret between the tags.
 */
export function applyRichTextTag(
  value: string,
  start: number,
  end: number,
  tag: RichTextTag,
  tagValue: string
): RichTextEdit {
  const open: string = `[${tag}=${tagValue}]`
  const tokens: RichTextToken[] = tokenizeRichText(value)
  const {
    wrappers,
    contentStart,
    contentEnd
  }: { wrappers: Wrapper[]; contentStart: number; contentEnd: number } = findWrappers(
    tokens,
    start,
    end
  )
  const existing: Wrapper | undefined = wrappers.find(
    (wrapper: Wrapper): boolean => wrapper.tag === tag
  )
  const innerPairs: boolean = tokens.some(
    (token: RichTextToken): boolean =>
      token.kind === 'open' &&
      token.tag === tag &&
      token.start >= contentStart &&
      token.start < contentEnd
  )

  if (existing && !innerPairs) {
    const delta: number = open.length - (existing.openEnd - existing.openStart)
    return {
      value: value.slice(0, existing.openStart) + open + value.slice(existing.openEnd),
      selectionStart: contentStart + delta,
      selectionEnd: contentEnd + delta
    }
  }

  if (start === end) {
    return {
      value: value.slice(0, start) + open + `[/${tag}]` + value.slice(end),
      selectionStart: start + open.length,
      selectionEnd: start + open.length
    }
  }

  return restyleSelection(
    value,
    start,
    end,
    (span: RichTextSpan): RichTextSpan =>
      tag === 'color' ? { ...span, color: tagValue } : { ...span, size: Number(tagValue) }
  )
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
    const text: string = escapeRichText(span.text)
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

/** Widens `[start, end)` to whole tags and escapes, and to every tag pair that overlaps it. */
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
      if (token.kind === 'text') {
        // An escape such as `\[` is two characters standing for one; never cut it in half.
        if (token.text.length === token.end - token.start) continue
        if (token.start < regionStart && regionStart < token.end) {
          regionStart = token.start
          changed = true
        }
        if (token.start < regionEnd && regionEnd < token.end) {
          regionEnd = token.end
          changed = true
        }
        continue
      }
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
 * Rewrites the tag pairs that overlap `[start, end)` after changing the style of the selected
 * text with `restyle`. Text outside the selection keeps its formatting, no orphan tags are left,
 * and the visible text does not change.
 */
function restyleSelection(
  value: string,
  start: number,
  end: number,
  restyle: (span: RichTextSpan) => RichTextSpan
): RichTextEdit {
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
  // A selection without visible characters has nothing to restyle.
  if (plainStart === plainEnd) return { value, selectionStart: start, selectionEnd: end }

  const rewritten: string = serializeSpans(
    restyleSpans(parseRichText(inner), plainStart, plainEnd, restyle)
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

/** Removes colour and size from the selected text only. */
export function clearRichTextTags(value: string, start: number, end: number): RichTextEdit {
  return restyleSelection(
    value,
    start,
    end,
    (span: RichTextSpan): RichTextSpan => ({
      text: span.text
    })
  )
}

/** True when the selection holds visible text that carries a colour or a size. */
export function canClearRichTextFormatting(value: string, start: number, end: number): boolean {
  if (start >= end) return false
  const tokens: RichTextToken[] = tokenizeRichText(value)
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
