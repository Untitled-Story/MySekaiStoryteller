import type { ChangeEvent, JSX, ReactNode, SyntheticEvent } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ALargeSmall, Palette, RemoveFormatting } from 'lucide-react'
import { useIsTouchViewport } from '@/hooks/useViewportMode'
import { cn } from '@/lib/style'
import { parseRichText, richTextStyleAt, type RichTextSpan } from '@/story/richTextMarkup'
import {
  applyRichTextTag,
  canClearRichTextFormatting,
  clearRichTextTags,
  type RichTextEdit,
  type RichTextTag
} from './richTextEditing'

type RichTextPanel = 'color' | 'size' | null

type TextSelection = {
  start: number
  end: number
}

type ColorPreset = {
  key: string
  value: string
  labelKey: string
}

type SizePreset = {
  value: number
  labelKey: string
  className: string
}

const DEFAULT_COLOR: string = '#ffffffdc'
const FALLBACK_CUSTOM_COLOR: string = '#ff99bb'

const COLOR_PRESETS: readonly ColorPreset[] = [
  { key: 'default', value: DEFAULT_COLOR, labelKey: 'editor.richTextColorDefault' },
  { key: 'pink', value: '#ff99bb', labelKey: 'editor.richTextColorPink' },
  { key: 'red', value: '#ff3355', labelKey: 'editor.richTextColorRed' },
  { key: 'orange', value: '#ffa94d', labelKey: 'editor.richTextColorOrange' },
  { key: 'yellow', value: '#ffe066', labelKey: 'editor.richTextColorYellow' },
  { key: 'green', value: '#8ce99a', labelKey: 'editor.richTextColorGreen' },
  { key: 'blue', value: '#66ccff', labelKey: 'editor.richTextColorBlue' },
  { key: 'purple', value: '#b197fc', labelKey: 'editor.richTextColorPurple' }
]

const SIZE_PRESETS: readonly SizePreset[] = [
  { value: 0.7, labelKey: 'editor.richTextSizeSmall', className: 'text-[11px]' },
  { value: 1, labelKey: 'editor.richTextSizeNormal', className: 'text-xs' },
  { value: 1.4, labelKey: 'editor.richTextSizeLarge', className: 'text-sm' },
  { value: 2, labelKey: 'editor.richTextSizeHuge', className: 'text-base' }
]

/**
 * Keeps the text field focused (and the on-screen keyboard open) while a toolbar control is
 * pressed. Pointer events alone are not enough on every touch WebView: some still move focus on
 * the compatibility mouse events that follow, so both are cancelled.
 */
function keepTextFocus(event: SyntheticEvent): void {
  event.preventDefault()
}

function sameColor(left: string | undefined, right: string): boolean {
  return (left ?? DEFAULT_COLOR).toLowerCase() === right.toLowerCase()
}

function nativeColorValue(color: string | undefined): string {
  return color && /^#[0-9a-f]{6}/i.test(color) ? color.slice(0, 7) : FALLBACK_CUSTOM_COLOR
}

function ToolbarButton({
  label,
  touch,
  pressed,
  disabled,
  onClick,
  children
}: {
  label: string
  touch: boolean
  pressed?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      className={cn(
        'inline-flex touch-manipulation items-center justify-center gap-1.5 rounded-md text-muted-foreground outline-none transition-[background-color,color,opacity,transform] duration-150 ease-out select-none [-webkit-tap-highlight-color:transparent] hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-95 active:bg-accent disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100 [&_svg]:size-4 [&_svg]:shrink-0',
        touch ? 'h-11 min-w-11 px-3' : 'h-8 min-w-8 px-2',
        pressed && 'bg-accent text-foreground'
      )}
      onPointerDown={keepTextFocus}
      onMouseDown={keepTextFocus}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/** A panel that stays mounted, and fades while the shared panel container resizes around it. */
function PanelLayer({ active, children }: { active: boolean; children: ReactNode }): JSX.Element {
  return (
    <div
      inert={!active}
      className={cn(
        'col-start-1 row-start-1 transition-opacity duration-150 ease-out motion-reduce:transition-none',
        active ? 'opacity-100' : 'pointer-events-none opacity-0'
      )}
    >
      {children}
    </div>
  )
}

/**
 * Dialogue text field with `[color=..]` / `[size=..]` formatting controls. The toolbar never takes
 * focus from the text field, so the selection and the on-screen keyboard survive every tap.
 */
export function RichTextField({
  label,
  value,
  placeholder,
  tourId,
  onChange,
  onBlur
}: {
  label: string
  value: string
  placeholder?: string
  tourId?: string
  onChange: (value: string, merge: boolean) => void
  onBlur: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const touch: boolean = useIsTouchViewport()
  const textareaRef: React.RefObject<HTMLTextAreaElement | null> =
    useRef<HTMLTextAreaElement | null>(null)
  const [panel, setPanel] = useState<RichTextPanel>(null)
  const [selection, setSelection] = useState<TextSelection>({ start: 0, end: 0 })
  const [pendingSelection, setPendingSelection] = useState<TextSelection | null>(null)

  const spans: RichTextSpan[] = useMemo((): RichTextSpan[] => parseRichText(value), [value])
  const hasMarkup: boolean = spans.some(
    (span: RichTextSpan): boolean => span.color !== undefined || span.size !== undefined
  )
  // The preview keeps its last content while it collapses, so it does not empty out mid-animation.
  const [heldSpans, setHeldSpans] = useState<RichTextSpan[]>(spans)
  if (hasMarkup && heldSpans !== spans) setHeldSpans(spans)
  const previewSpans: RichTextSpan[] = hasMarkup ? spans : heldSpans

  const caretStyle: Omit<RichTextSpan, 'text'> = useMemo(
    (): Omit<RichTextSpan, 'text'> => richTextStyleAt(value, selection.start),
    [value, selection.start]
  )
  const selectionEmpty: boolean = selection.start === selection.end
  const canClear: boolean = canClearRichTextFormatting(value, selection.start, selection.end)
  const sizeIndex: number = SIZE_PRESETS.findIndex(
    (preset: SizePreset): boolean => preset.value === (caretStyle.size ?? 1)
  )

  useLayoutEffect((): void => {
    const element: HTMLTextAreaElement | null = textareaRef.current
    if (!pendingSelection || !element) return
    element.setSelectionRange(pendingSelection.start, pendingSelection.end)
    setSelection(pendingSelection)
    setPendingSelection(null)
  }, [pendingSelection])

  useEffect((): (() => void) => {
    // Selection handles dragged on a touch screen only report through `selectionchange`.
    function onSelectionChange(): void {
      if (document.activeElement === textareaRef.current) syncSelection()
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return (): void => document.removeEventListener('selectionchange', onSelectionChange)
  }, [])

  function syncSelection(): void {
    const element: HTMLTextAreaElement | null = textareaRef.current
    if (!element) return
    setSelection(
      (previous: TextSelection): TextSelection =>
        previous.start === element.selectionStart && previous.end === element.selectionEnd
          ? previous
          : { start: element.selectionStart, end: element.selectionEnd }
    )
  }

  function commit(edit: RichTextEdit, merge: boolean, focus: boolean): void {
    onChange(edit.value, merge)
    setPendingSelection({ start: edit.selectionStart, end: edit.selectionEnd })
    if (focus) textareaRef.current?.focus({ preventScroll: true })
  }

  function applyTag(tag: RichTextTag, tagValue: string, merge: boolean): void {
    const element: HTMLTextAreaElement | null = textareaRef.current
    if (!element) return
    const { selectionStart, selectionEnd }: HTMLTextAreaElement = element
    commit(
      applyRichTextTag(value, selectionStart, selectionEnd, tag, tagValue),
      merge,
      selectionStart === selectionEnd
    )
  }

  function clearTags(): void {
    const element: HTMLTextAreaElement | null = textareaRef.current
    if (!element) return
    commit(clearRichTextTags(value, element.selectionStart, element.selectionEnd), false, false)
  }

  function togglePanel(next: Exclude<RichTextPanel, null>): void {
    setPanel((current: RichTextPanel): RichTextPanel => (current === next ? null : next))
  }

  const swatchButton: string = cn(
    'group inline-flex touch-manipulation items-center justify-center rounded-full outline-none select-none [-webkit-tap-highlight-color:transparent]',
    touch ? 'size-11' : 'size-8'
  )
  const swatchDot: string = cn(
    'block rounded-full border border-black/10 transition-[box-shadow,transform] duration-150 ease-out group-focus-visible:ring-[3px] group-focus-visible:ring-ring/50 group-active:scale-90 motion-reduce:transition-none motion-reduce:group-active:scale-100',
    touch ? 'size-7' : 'size-5'
  )

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-md border shadow-xs transition-[border-color,box-shadow] duration-150 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 motion-reduce:transition-none">
        <div
          role="toolbar"
          aria-label={t('editor.richTextToolbar')}
          className={cn('flex items-center gap-1 px-1.5', touch ? 'py-1' : 'py-0.5')}
        >
          <ToolbarButton
            label={t('editor.richTextColor')}
            touch={touch}
            pressed={panel === 'color'}
            onClick={(): void => togglePanel('color')}
          >
            <Palette />
            <span
              aria-hidden
              className="size-3 rounded-full border border-black/10 transition-colors duration-150 motion-reduce:transition-none"
              style={{ backgroundColor: caretStyle.color ?? DEFAULT_COLOR }}
            />
          </ToolbarButton>
          <ToolbarButton
            label={t('editor.richTextSize')}
            touch={touch}
            pressed={panel === 'size'}
            onClick={(): void => togglePanel('size')}
          >
            <ALargeSmall />
          </ToolbarButton>
          <ToolbarButton
            label={t('editor.richTextClear')}
            touch={touch}
            disabled={!canClear}
            onClick={clearTags}
          >
            <RemoveFormatting />
          </ToolbarButton>
        </div>

        <div
          className={cn(
            'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
            panel ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="border-t px-2 pt-2 pb-1">
              <div className="grid">
                <PanelLayer active={panel === 'color'}>
                  <div className="flex flex-wrap gap-x-0.5 gap-y-0.5">
                    {COLOR_PRESETS.map(
                      (preset: ColorPreset): JSX.Element => (
                        <button
                          key={preset.key}
                          type="button"
                          aria-label={t(preset.labelKey)}
                          title={t(preset.labelKey)}
                          aria-pressed={sameColor(caretStyle.color, preset.value)}
                          className={swatchButton}
                          onPointerDown={keepTextFocus}
                          onMouseDown={keepTextFocus}
                          onClick={(): void => applyTag('color', preset.value, false)}
                        >
                          <span
                            className={cn(
                              swatchDot,
                              sameColor(caretStyle.color, preset.value) &&
                                'ring-2 ring-ring ring-offset-2 ring-offset-background'
                            )}
                            style={{ backgroundColor: preset.value }}
                          />
                        </button>
                      )
                    )}
                    <label
                      title={t('editor.richTextCustomColor')}
                      className={cn(swatchButton, 'relative cursor-pointer')}
                    >
                      <span
                        className={cn(
                          swatchDot,
                          'bg-[conic-gradient(#ff3355,#ffe066,#8ce99a,#66ccff,#b197fc,#ff3355)]'
                        )}
                      />
                      <input
                        type="color"
                        aria-label={t('editor.richTextCustomColor')}
                        value={nativeColorValue(caretStyle.color)}
                        className="absolute inset-0 size-full cursor-pointer opacity-0"
                        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                          // Merged so that dragging the picker is one undo step.
                          applyTag('color', event.currentTarget.value, true)
                        }
                      />
                    </label>
                  </div>
                </PanelLayer>
                <PanelLayer active={panel === 'size'}>
                  <div
                    role="radiogroup"
                    aria-label={t('editor.richTextSize')}
                    className="relative my-1 grid grid-cols-4 rounded-md border bg-muted/40 p-0.5"
                  >
                    <span
                      aria-hidden
                      className="absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/4)] rounded-[5px] bg-background shadow-xs transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none"
                      style={{
                        transform: `translateX(${Math.max(sizeIndex, 0) * 100}%)`,
                        opacity: sizeIndex < 0 ? 0 : 1
                      }}
                    />
                    {SIZE_PRESETS.map(
                      (preset: SizePreset): JSX.Element => (
                        <button
                          key={preset.value}
                          type="button"
                          role="radio"
                          aria-checked={preset.value === (caretStyle.size ?? 1)}
                          className={cn(
                            'relative z-10 touch-manipulation rounded-[5px] font-medium outline-none transition-colors duration-150 select-none [-webkit-tap-highlight-color:transparent] focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none',
                            touch ? 'h-10' : 'h-8',
                            preset.className,
                            preset.value === (caretStyle.size ?? 1)
                              ? 'text-foreground'
                              : 'text-muted-foreground active:text-foreground'
                          )}
                          onPointerDown={keepTextFocus}
                          onMouseDown={keepTextFocus}
                          onClick={(): void => applyTag('size', String(preset.value), false)}
                        >
                          {t(preset.labelKey)}
                        </button>
                      )
                    )}
                  </div>
                </PanelLayer>
              </div>
              <p
                className={cn(
                  'h-5 text-[11px] leading-5 text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none',
                  selectionEmpty ? 'opacity-100' : 'opacity-0'
                )}
              >
                {t('editor.richTextSelectHint')}
              </p>
            </div>
          </div>
        </div>

        <textarea
          ref={textareaRef}
          aria-label={label}
          data-tour={tourId}
          className="block min-h-24 w-full resize-y border-t bg-transparent px-3 py-2 text-sm leading-6 outline-none"
          value={value}
          placeholder={placeholder}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
            onChange(event.currentTarget.value, true)
            syncSelection()
          }}
          onSelect={syncSelection}
          onKeyUp={syncSelection}
          onPointerUp={syncSelection}
          onBlur={onBlur}
        />
      </div>

      <div
        aria-hidden={!hasMarkup}
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
          hasMarkup ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="rounded-md bg-slate-600 px-3 py-2.5">
            <p className="mb-1 text-[11px] text-white/60">{t('editor.richTextPreview')}</p>
            <p className="text-[15px] leading-7 break-words whitespace-pre-wrap text-white/90 [text-shadow:0_0_3px_rgb(74_73_104/0.9)]">
              {previewSpans.map(
                (span: RichTextSpan, index: number): JSX.Element => (
                  <span
                    key={index}
                    style={{
                      color: span.color,
                      fontSize: span.size === undefined ? undefined : `${span.size}em`
                    }}
                  >
                    {span.text}
                  </span>
                )
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
