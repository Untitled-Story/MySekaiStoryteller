import { CanvasTextMetrics, Container, Text, TextStyle } from 'pixi.js'
import type { TextStyleOptions } from 'pixi.js'
import { parseRichText, type RichTextSpan } from './richTextMarkup'

export type RichDialogueTextOptions = {
  fontFamily: string
  fontSize: number
  lineHeight: number
  fill: string
  stroke: NonNullable<TextStyleOptions['stroke']>
  wrapWidth: number
}

const CJK_PATTERN: RegExp = /[⺀-鿿豈-﫿＀-￯]/
// Matches what Pixi treats as breaking spaces: not the non-breaking spaces U+00A0, U+2007, U+202F.
const WHITESPACE_PATTERN: RegExp = /[^\S\u00a0\u2007\u202f]/

type Glyph = {
  char: string
  color: string | undefined
  size: number
  width: number
}

type Run = {
  chars: string[]
  color: string | undefined
  size: number
  start: number
  x: number
  y: number
  node: Text | null
}

/**
 * Renders dialogue markup as one canvas `Text` per run of identically styled characters, so
 * fonts registered through `document.fonts` keep working. Each reveal step only re-rasterizes
 * the single run that is still being typed.
 */
export class RichDialogueText extends Container {
  private readonly options: RichDialogueTextOptions
  private readonly measureStyles: Map<number, TextStyle> = new Map<number, TextStyle>()
  private readonly charWidths: Map<string, number> = new Map<string, number>()
  private runs: Run[] = []
  private total: number = 0

  public constructor(options: RichDialogueTextOptions) {
    super()
    this.options = options
  }

  /** Number of revealable characters in the current content. */
  public get length(): number {
    return this.total
  }

  public setContent(markup: string): void {
    for (const child of this.removeChildren()) child.destroy()
    // Pixi would split a lone \r into a second line inside one run, which layout does not account for.
    this.runs = this.layout(parseRichText(markup.replace(/\r\n?/g, '\n')))
    this.total = this.runs.reduce((sum: number, run: Run): number => sum + run.chars.length, 0)
  }

  public reveal(count: number): void {
    for (const run of this.runs) {
      const visible: number = Math.max(0, Math.min(run.chars.length, count - run.start))
      if (visible === 0) {
        if (run.node) run.node.visible = false
        continue
      }
      run.node ??= this.createNode(run)
      run.node.visible = true
      run.node.text =
        visible === run.chars.length ? run.chars.join('') : run.chars.slice(0, visible).join('')
    }
  }

  /**
   * Wraps like CSS `overflow-wrap: break-word`: CJK characters may break anywhere, other text
   * breaks after spaces, and a word wider than a whole line is split by characters.
   */
  private wrap(spans: readonly RichTextSpan[]): Glyph[][] {
    const lines: Glyph[][] = [[]]
    let lineWidth: number = 0
    let token: Glyph[] = []
    let wordWidth: number = 0
    let spaceWidth: number = 0

    const newLine = (): void => {
      lines.push([])
      lineWidth = 0
    }
    const flush = (): void => {
      if (token.length === 0) return
      if (lines[lines.length - 1].length > 0 && lineWidth + wordWidth > this.options.wrapWidth) {
        newLine()
      }
      for (const glyph of token) {
        const overflows: boolean = lineWidth + glyph.width > this.options.wrapWidth
        if (
          overflows &&
          lines[lines.length - 1].length > 0 &&
          !WHITESPACE_PATTERN.test(glyph.char)
        ) {
          newLine()
        }
        lines[lines.length - 1].push(glyph)
        lineWidth += glyph.width
      }
      token = []
      wordWidth = 0
      spaceWidth = 0
    }

    for (const span of spans) {
      const size: number = span.size ?? 1
      for (const char of span.text) {
        if (char === '\n') {
          flush()
          newLine()
          continue
        }
        const glyph: Glyph = { char, color: span.color, size, width: this.measure(char, size) }
        if (CJK_PATTERN.test(char)) {
          flush()
          token.push(glyph)
          wordWidth = glyph.width
          flush()
        } else if (WHITESPACE_PATTERN.test(char)) {
          token.push(glyph)
          spaceWidth += glyph.width
        } else {
          if (spaceWidth > 0) flush()
          token.push(glyph)
          wordWidth += glyph.width
        }
      }
    }
    flush()

    return lines
  }

  private layout(spans: readonly RichTextSpan[]): Run[] {
    const lines: Glyph[][] = this.wrap(spans)
    const runs: Run[] = []
    let top: number = 0
    let start: number = 0

    for (const line of lines) {
      const maxSize: number = line.reduce(
        (max: number, glyph: Glyph): number => Math.max(max, glyph.size),
        1
      )
      const lineHeight: number = this.options.lineHeight * maxSize
      let x: number = 0
      let current: Run | null = null

      for (const glyph of line) {
        if (!current || current.color !== glyph.color || current.size !== glyph.size) {
          if (current) x += this.measure(current.chars.join(''), current.size)
          current = {
            chars: [],
            color: glyph.color,
            size: glyph.size,
            start,
            x,
            y: top + lineHeight,
            node: null
          }
          runs.push(current)
        }
        current.chars.push(glyph.char)
        start++
      }
      top += lineHeight
    }

    return runs
  }

  private createNode(run: Run): Text {
    const node: Text = new Text({
      text: '',
      style: {
        align: 'left',
        fill: run.color ?? this.options.fill,
        fontFamily: this.options.fontFamily,
        fontSize: this.options.fontSize * run.size,
        stroke: this.options.stroke
      }
    })
    node.anchor.set(0, 1)
    node.position.set(run.x, run.y)
    this.addChild(node)
    return node
  }

  private measure(text: string, size: number): number {
    const key: string = `${size}\n${text}`
    const cached: number | undefined = this.charWidths.get(key)
    if (cached !== undefined) return cached

    let style: TextStyle | undefined = this.measureStyles.get(size)
    if (!style) {
      style = new TextStyle({
        fontFamily: this.options.fontFamily,
        fontSize: this.options.fontSize * size
      })
      this.measureStyles.set(size, style)
    }
    const width: number = CanvasTextMetrics.measureText(text, style).width
    if (text.length <= 1) this.charWidths.set(key, width)
    return width
  }
}
