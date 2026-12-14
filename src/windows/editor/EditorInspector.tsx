import type {
  ChangeEvent,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent
} from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Copy, Layers3, Save, Shuffle, SlidersHorizontal, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Switch } from '@/components/ui/Switch'
import {
  createBuiltinVisualEffectRegistry,
  defaultParameterAnimation,
  getBuiltinSnippetDefinition,
  getExtensionSnippetHandler,
  listExtensionVisualEffects,
  storyFieldOptions,
  type ExtensionVisualEffectEntry,
  type StorySnippetFieldDefinition,
  type StoryVisualEffectTargetType
} from '@/story'
import { ExtensionSlot } from '@/extensions'
import { DEFAULT_EFFECT_PLACEMENT } from '@/story'
import type {
  BackgroundAsset,
  EffectAsset,
  EffectPlacement,
  ModelAsset,
  ProjectAssetKind,
  ProjectAssets,
  VoiceAsset
} from '@/project/assets'
import type { ModelRegistry } from '@/modelRegistry/schema'
import { NATSUME_PLACEMENT_PRESET_NAMES } from '@/story/schema'
import type { VisualEffectData } from '@/story/schema'
import { cn } from '@/lib/style'
import { fuzzyMatchOptions } from '@/lib/fuzzyMatch'
import {
  getAssetItems,
  getAssetOptionLabel,
  NODE_PRESENTATIONS,
  TONE_CLASS_NAMES,
  type EditorAssetItem,
  type EditorAssetSelection
} from './editorCatalog'
import {
  countSnippetSubtree,
  findAppliedEffectsBeforeNode,
  findEditorNodePath,
  updateSnippetValue,
  type EditorAppliedEffect,
  type EditorNode,
  type EditorStory
} from './editorDocument'
import { useTranslation } from 'react-i18next'
import {
  localizeAssetKind,
  localizeSnippetDescription,
  localizeSnippetFieldLabel,
  localizeSnippetOptionLabel,
  localizeSnippetPlaceholder
} from './editorLocalization'
import { i18n } from '@/i18n'
import { RichTextField } from './RichTextField'

type ValueAtPath = unknown

const EDITOR_VISUAL_EFFECT_REGISTRY = createBuiltinVisualEffectRegistry()

export function EditorInspector({
  story,
  selectedNode,
  selectedNodes,
  selectedNodePath,
  assets,
  modelRegistry,
  onStoryChange,
  onInputBlur,
  onSaveEffectPlacement,
  onDuplicate,
  onDelete
}: {
  story: EditorStory
  selectedNode: EditorNode | null
  selectedNodes: readonly EditorNode[]
  selectedNodePath: string
  assets: ProjectAssets
  modelRegistry: ModelRegistry
  onStoryChange: (story: EditorStory, mergeKey?: string) => void
  onInputBlur: () => void
  onSaveEffectPlacement: (effectKey: string, placement: EffectPlacement) => void
  onDuplicate: () => void
  onDelete: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const multiSelected: boolean = selectedNodes.length > 1
  const copyLabel: string = multiSelected ? t('editor.copySnippets') : t('editor.copySnippet')
  const deleteLabel: string = multiSelected ? t('editor.deleteSnippets') : t('editor.deleteSnippet')
  return (
    <aside
      data-tour="editor-inspector"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l bg-background"
    >
      <div className="flex h-12 shrink-0 items-center border-b px-4">
        <SlidersHorizontal className="mr-2 size-4 text-muted-foreground" />
        <span className="text-sm font-medium">{t('editor.inspector')}</span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label={copyLabel}
            title={copyLabel}
            disabled={selectedNodes.length === 0}
            onClick={onDuplicate}
          >
            <Copy className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 text-destructive hover:text-destructive"
            aria-label={deleteLabel}
            title={deleteLabel}
            disabled={selectedNodes.length === 0}
            onClick={onDelete}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin scrollbar-thumb-muted-foreground/25 scrollbar-track-transparent">
        {multiSelected ? (
          <MultiSelectInspectorContent nodes={selectedNodes} />
        ) : selectedNode ? (
          <SnippetInspectorContent
            story={story}
            node={selectedNode}
            path={selectedNodePath}
            assets={assets}
            modelRegistry={modelRegistry}
            onStoryChange={onStoryChange}
            onInputBlur={onInputBlur}
            onSaveEffectPlacement={onSaveEffectPlacement}
          />
        ) : (
          <EmptyInspector />
        )}
      </div>
      <ExtensionSlot
        name="editor.inspector.footer"
        selectedSnippetId={selectedNode?.id ?? null}
        selectedSnippet={selectedNode}
        className="shrink-0 flex-col items-stretch border-t px-4 py-2"
      />
    </aside>
  )
}

function MultiSelectInspectorContent({ nodes }: { nodes: readonly EditorNode[] }): JSX.Element {
  const { t } = useTranslation()
  const typeCounts: Map<string, number> = new Map()
  for (const node of nodes) {
    typeCounts.set(node.type, (typeCounts.get(node.type) ?? 0) + 1)
  }
  const typeSummary: string = [...typeCounts.entries()]
    .map(([type, count]: [string, number]): string => `${type} ×${count}`)
    .join(' · ')

  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <Layers3 className="size-8 text-muted-foreground" />
      <div>
        <p className="text-sm font-medium">
          {t('editor.snippetsSelected', { count: nodes.length })}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{typeSummary}</p>
      </div>
      <p className="max-w-xs text-xs leading-5 text-muted-foreground">
        {t('editor.multiSelectInspectorDetail')}
      </p>
    </div>
  )
}

const NATSUME_PRESET_LABEL_KEYS = {
  face: 'editor.effectPresetFace',
  body: 'editor.effectPresetBody',
  feet: 'editor.effectPresetFeet'
} as const

function SnippetInspectorContent({
  story,
  node,
  path,
  assets,
  modelRegistry,
  onStoryChange,
  onInputBlur,
  onSaveEffectPlacement
}: {
  story: EditorStory
  node: EditorNode
  path: string
  assets: ProjectAssets
  modelRegistry: ModelRegistry
  onStoryChange: (story: EditorStory, mergeKey?: string) => void
  onInputBlur: () => void
  onSaveEffectPlacement: (effectKey: string, placement: EffectPlacement) => void
}): JSX.Element {
  const { t } = useTranslation()
  const definition = getBuiltinSnippetDefinition(node.type)
  const presentation = NODE_PRESENTATIONS[node.type]
  const Icon = presentation.icon
  const standardFields: readonly StorySnippetFieldDefinition[] = definition.fields.filter(
    (field: StorySnippetFieldDefinition): boolean => !field.advanced
  )
  const advancedFields: readonly StorySnippetFieldDefinition[] = definition.fields.filter(
    (field: StorySnippetFieldDefinition): boolean => Boolean(field.advanced)
  )

  function update(pathSegments: readonly string[], value: unknown, merge = false): void {
    const mergeKey: string | undefined = merge ? `${node.id}:${pathSegments.join('.')}` : undefined
    onStoryChange(updateSnippetValue(story, node.id, pathSegments, value), mergeKey)
  }

  return (
    <>
      <div className="border-b px-4 py-4">
        <div className="flex items-start gap-3">
          <span
            className={cn(
              'flex size-9 shrink-0 items-center justify-center rounded-md',
              TONE_CLASS_NAMES[presentation.tone]
            )}
          >
            <Icon className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{definition.label}</p>
            <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">{path}</p>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              {localizeSnippetDescription(definition)}
            </p>
          </div>
        </div>
      </div>
      <div className="space-y-5 px-4 py-5">
        {node.type === 'ext' ? (
          <ExtensionSnippetInspector
            node={node}
            onUpdateData={(nextData: unknown): void => update(['data'], nextData)}
          />
        ) : null}
        {standardFields.map(
          (field: StorySnippetFieldDefinition, index: number): JSX.Element => (
            <SnippetField
              key={`${field.kind}:${field.path.join('.')}:${index}`}
              field={field}
              story={story}
              node={node}
              assets={assets}
              modelRegistry={modelRegistry}
              onValueChange={update}
              onInputBlur={onInputBlur}
              onSaveEffectPlacement={onSaveEffectPlacement}
            />
          )
        )}
        {advancedFields.length > 0 && (
          <details className="group overflow-hidden rounded-md border bg-muted/15">
            <summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3 text-xs font-medium text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
              {t('editor.advanced')}
            </summary>
            <div className="space-y-4 border-t px-3 py-3">
              {advancedFields.map(
                (field: StorySnippetFieldDefinition, index: number): JSX.Element => (
                  <SnippetField
                    key={`${field.kind}:${field.path.join('.')}:advanced:${index}`}
                    field={field}
                    story={story}
                    node={node}
                    assets={assets}
                    modelRegistry={modelRegistry}
                    onValueChange={update}
                    onInputBlur={onInputBlur}
                    onSaveEffectPlacement={onSaveEffectPlacement}
                  />
                )
              )}
            </div>
          </details>
        )}
        {node.type === 'Parallel' && (
          <div className="rounded-md border border-dashed px-3 py-3 text-xs text-muted-foreground">
            {t('editor.parallelSummary', { count: countSnippetSubtree(node) - 1 })}
          </div>
        )}
        <div className="border-t pt-5">
          <FieldLabel label={t('editor.delay')} />
          <NumberInput
            value={node.delay}
            min={0}
            step={0.1}
            suffix="s"
            onValueChange={(value: number): void => update(['delay'], value)}
            onBlur={onInputBlur}
          />
        </div>
      </div>
    </>
  )
}

function SnippetField({
  field,
  story,
  node,
  assets,
  modelRegistry,
  onValueChange,
  onInputBlur,
  onSaveEffectPlacement
}: {
  field: StorySnippetFieldDefinition
  story: EditorStory
  node: EditorNode
  assets: ProjectAssets
  modelRegistry: ModelRegistry
  onValueChange: (path: readonly string[], value: unknown, merge?: boolean) => void
  onInputBlur: () => void
  onSaveEffectPlacement: (effectKey: string, placement: EffectPlacement) => void
}): JSX.Element {
  const { t } = useTranslation()
  const localizedLabel: string = localizeSnippetFieldLabel(field.label)
  const value: ValueAtPath = getValueAtPath(node, field.path)

  if (field.kind === 'effect-reference') {
    const selectedEffectId: string = typeof value === 'string' ? value : ''
    const availableEffects: EditorAppliedEffect[] = findAppliedEffectsBeforeNode(story, node.id)
    const hasMissingSelection: boolean =
      Boolean(selectedEffectId) &&
      !availableEffects.some(
        (effectNode: EditorAppliedEffect): boolean => effectNode.data.effectId === selectedEffectId
      )

    return (
      <FieldGroup label={localizedLabel}>
        <select
          aria-label={localizedLabel}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          value={selectedEffectId}
          disabled={availableEffects.length === 0 && !hasMissingSelection}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
            onValueChange(field.path, event.currentTarget.value)
          }
        >
          {availableEffects.length === 0 && !hasMissingSelection && (
            <option value="">{t('editor.noRemovableEffect')}</option>
          )}
          {hasMissingSelection && (
            <option value={selectedEffectId}>
              {t('editor.effectNotFound', { id: selectedEffectId })}
            </option>
          )}
          {availableEffects.map(
            (effectNode: EditorAppliedEffect): JSX.Element => (
              <option key={effectNode.id} value={effectNode.data.effectId}>
                {effectReferenceLabel(story, effectNode)}
              </option>
            )
          )}
        </select>
      </FieldGroup>
    )
  }

  if (field.kind === 'model-motion') {
    const textValue: string = typeof value === 'string' ? value : ''
    const options: readonly string[] = getModelMotionOptions(
      node,
      assets,
      modelRegistry,
      field.catalog
    )
    return (
      <FieldGroup label={localizedLabel}>
        <FuzzyCombobox
          label={localizedLabel}
          value={textValue}
          options={options}
          placeholder={localizeSnippetPlaceholder(field.placeholder)}
          emptyText={options.length === 0 ? t('editor.modelNoIndex') : t('editor.modelNoMatch')}
          onChange={(nextValue: string): void =>
            onValueChange(field.path, field.optional && !nextValue ? undefined : nextValue, true)
          }
          onBlur={onInputBlur}
        />
      </FieldGroup>
    )
  }

  if (field.kind === 'richtext') {
    const textValue: string = typeof value === 'string' ? value : ''
    return (
      <FieldGroup label={localizedLabel}>
        <RichTextField
          label={localizedLabel}
          value={textValue}
          placeholder={localizeSnippetPlaceholder(field.placeholder)}
          tourId={
            node.type === 'Talk' && field.path.join('.') === 'data.content'
              ? 'editor-talk-content'
              : undefined
          }
          onChange={(nextValue: string, merge: boolean): void =>
            onValueChange(field.path, nextValue, merge)
          }
          onBlur={onInputBlur}
        />
      </FieldGroup>
    )
  }

  if (field.kind === 'text' || field.kind === 'textarea') {
    const textValue: string = typeof value === 'string' ? value : ''
    const onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void = (
      event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ): void => {
      const nextValue: string = event.currentTarget.value
      onValueChange(field.path, field.optional && !nextValue ? undefined : nextValue, true)
    }
    return (
      <FieldGroup label={localizedLabel}>
        {field.kind === 'textarea' ? (
          <textarea
            aria-label={localizedLabel}
            data-tour={
              node.type === 'Talk' && field.path.join('.') === 'data.content'
                ? 'editor-talk-content'
                : undefined
            }
            className="min-h-24 w-full resize-y rounded-md border bg-transparent px-3 py-2 text-sm leading-6 shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            value={textValue}
            placeholder={localizeSnippetPlaceholder(field.placeholder)}
            onChange={onChange}
            onBlur={onInputBlur}
          />
        ) : (
          <Input
            value={textValue}
            placeholder={localizeSnippetPlaceholder(field.placeholder)}
            readOnly={field.readOnly}
            className="h-8 text-sm"
            onChange={onChange}
            onBlur={onInputBlur}
          />
        )}
      </FieldGroup>
    )
  }

  if (field.kind === 'number') {
    return (
      <FieldGroup label={localizedLabel}>
        <NumberInput
          value={typeof value === 'number' ? value : 0}
          min={field.min}
          step={field.step}
          suffix={field.suffix}
          onValueChange={(nextValue: number): void => onValueChange(field.path, nextValue)}
          onBlur={onInputBlur}
        />
      </FieldGroup>
    )
  }

  if (field.kind === 'select') {
    return (
      <FieldGroup label={localizedLabel}>
        <select
          aria-label={localizedLabel}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          value={typeof value === 'string' ? value : ''}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
            onValueChange(field.path, event.currentTarget.value)
          }
        >
          {field.options.map(
            (option): JSX.Element => (
              <option key={option.value} value={option.value}>
                {localizeSnippetOptionLabel(option.label)}
              </option>
            )
          )}
        </select>
      </FieldGroup>
    )
  }

  if (field.kind === 'asset') {
    const selectedKey: string = typeof value === 'string' ? value : ''
    const assetOptions: EditorAssetItem[] = getAssetItems(assets, field.assetKind)
    const hasMissingSelection: boolean =
      Boolean(selectedKey) && !assetOptions.some((asset): boolean => asset.key === selectedKey)
    return (
      <FieldGroup label={localizedLabel}>
        <select
          aria-label={localizedLabel}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          value={selectedKey}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
            const nextKey: string = event.currentTarget.value
            onValueChange(field.path, field.optional && !nextKey ? undefined : nextKey)
          }}
        >
          {field.optional && (
            <option value="">
              {t('editor.unlinkedAsset', { kind: localizeAssetKind(field.assetKind) })}
            </option>
          )}
          {hasMissingSelection && (
            <option value={selectedKey}>{t('editor.missingAsset', { key: selectedKey })}</option>
          )}
          {assetOptions.map(
            (asset): JSX.Element => (
              <option key={asset.key} value={asset.key}>
                {getAssetOptionLabel(assets, field.assetKind, asset.key)} · {asset.key}
              </option>
            )
          )}
        </select>
      </FieldGroup>
    )
  }

  if (field.kind === 'position') {
    const position: { side: string; offset: number } = isPosition(value)
      ? value
      : { side: 'Center', offset: 0 }
    return (
      <FieldGroup label={localizedLabel}>
        <div className="grid grid-cols-[1fr_88px] gap-2">
          <select
            aria-label={localizedLabel}
            className="h-9 rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            value={position.side}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
              onValueChange(field.path, { ...position, side: event.currentTarget.value })
            }
          >
            {storyFieldOptions.sides.map(
              (option): JSX.Element => (
                <option key={option.value} value={option.value}>
                  {localizeSnippetOptionLabel(option.label)}
                </option>
              )
            )}
          </select>
          <NumberInput
            value={position.offset}
            step={1}
            suffix="px"
            onValueChange={(offset: number): void =>
              onValueChange(field.path, { ...position, offset })
            }
            onBlur={onInputBlur}
          />
        </div>
      </FieldGroup>
    )
  }

  if (field.kind === 'boolean') {
    return (
      <FieldGroup label={localizedLabel}>
        <div className="flex h-9 items-center justify-between rounded-md border px-3">
          <span className="text-xs text-muted-foreground">
            {value ? t('common.enabled') : t('common.disabled')}
          </span>
          <Switch
            checked={Boolean(value)}
            onCheckedChange={(checked: boolean): void => onValueChange(field.path, checked)}
          />
        </div>
      </FieldGroup>
    )
  }

  if (field.kind === 'color') {
    const color: string = typeof value === 'string' ? value : '#000000'
    return (
      <FieldGroup label={localizedLabel}>
        <div className="flex h-9 items-center gap-2 rounded-md border bg-background px-2 shadow-xs">
          <input
            aria-label={localizedLabel}
            type="color"
            value={color}
            className="size-5 cursor-pointer border-0 bg-transparent p-0"
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              onValueChange(field.path, event.currentTarget.value)
            }
          />
          <span className="font-mono text-xs text-muted-foreground">{color.toUpperCase()}</span>
        </div>
      </FieldGroup>
    )
  }

  if (field.kind === 'effect') {
    return (
      <EffectFields
        node={node}
        assets={assets}
        path={field.path}
        onValueChange={onValueChange}
        onInputBlur={onInputBlur}
        onSaveEffectPlacement={onSaveEffectPlacement}
      />
    )
  }

  return (
    <ParameterFields
      path={field.path}
      value={value}
      onValueChange={onValueChange}
      onInputBlur={onInputBlur}
    />
  )
}

function FuzzyCombobox({
  label,
  value,
  options,
  placeholder,
  emptyText,
  onChange,
  onBlur
}: {
  label: string
  value: string
  options: readonly string[]
  placeholder?: string
  emptyText: string
  onChange: (value: string) => void
  onBlur: () => void
}): JSX.Element {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [open, setOpen] = useState<boolean>(false)
  const [query, setQuery] = useState<string>('')
  const [activeIndex, setActiveIndex] = useState<number>(0)
  const matches: readonly string[] = useMemo((): readonly string[] => {
    const fuzzyMatches: readonly string[] = fuzzyMatchOptions(options, query, 60)
    if (query || !value || !options.includes(value) || fuzzyMatches.includes(value)) {
      return fuzzyMatches
    }
    return [value, ...fuzzyMatches.slice(0, 59)]
  }, [options, query, value])

  useEffect((): void => {
    setActiveIndex(0)
  }, [matches])

  function choose(nextValue: string): void {
    onChange(nextValue)
    setQuery(nextValue)
    setOpen(false)
    onBlur()
    inputRef.current?.focus()
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const wasOpen: boolean = open
      setOpen(true)
      setActiveIndex((current: number): number =>
        !wasOpen || matches.length === 0 ? 0 : Math.min(current + 1, matches.length - 1)
      )
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setActiveIndex((current: number): number => Math.max(current - 1, 0))
      return
    }
    if (event.key === 'Enter' && open && matches[activeIndex]) {
      event.preventDefault()
      choose(matches[activeIndex])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    }
  }

  return (
    <div className="relative">
      <Input
        ref={inputRef}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        value={value}
        placeholder={placeholder}
        className="h-9 font-mono text-xs"
        autoComplete="off"
        onFocus={(event): void => {
          setQuery('')
          setOpen(true)
          event.currentTarget.select()
        }}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => {
          const nextValue: string = event.currentTarget.value
          setQuery(nextValue)
          setOpen(true)
          onChange(nextValue)
        }}
        onKeyDown={handleKeyDown}
        onBlur={(): void => {
          setOpen(false)
          onBlur()
        }}
      />
      {open && (
        <div
          role="listbox"
          className="absolute z-50 mt-1 max-h-56 w-full overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md scrollbar-thin scrollbar-thumb-muted-foreground/25 scrollbar-track-transparent"
        >
          {matches.length > 0 ? (
            matches.map(
              (option: string, index: number): JSX.Element => (
                <button
                  key={option}
                  type="button"
                  role="option"
                  aria-selected={option === value}
                  className={cn(
                    'block w-full truncate rounded-sm px-2 py-1.5 text-left font-mono text-xs',
                    index === activeIndex && 'bg-accent text-accent-foreground',
                    option === value && 'font-semibold text-primary'
                  )}
                  title={option}
                  onMouseEnter={(): void => setActiveIndex(index)}
                  onMouseDown={(event: ReactMouseEvent<HTMLButtonElement>): void => {
                    event.preventDefault()
                    choose(option)
                  }}
                >
                  {option}
                </button>
              )
            )
          ) : (
            <p className="px-2 py-2 text-xs text-muted-foreground">{emptyText}</p>
          )}
        </div>
      )}
    </div>
  )
}

function getModelMotionOptions(
  node: EditorNode,
  assets: ProjectAssets,
  modelRegistry: ModelRegistry,
  catalog: 'motions' | 'facials'
): readonly string[] {
  if (node.type !== 'LayoutAppear' && node.type !== 'Motion') return []
  const modelAsset: ModelAsset | undefined = assets.models[node.data.model]
  if (!modelAsset) return []
  return modelRegistry.models[modelAsset.modelId]?.[catalog] ?? []
}

function EffectFields({
  node,
  assets,
  path,
  onValueChange,
  onInputBlur,
  onSaveEffectPlacement
}: {
  node: EditorNode
  assets: ProjectAssets
  path: readonly string[]
  onValueChange: (path: readonly string[], value: unknown, merge?: boolean) => void
  onInputBlur: () => void
  onSaveEffectPlacement: (effectKey: string, placement: EffectPlacement) => void
}): JSX.Element {
  const { t } = useTranslation()
  if (node.type !== 'ApplyEffect') return <></>

  const { target, effect } = node.data
  const modelKeys: string[] = Object.keys(assets.models)
  const effectKeys: string[] = Object.keys(assets.effects)
  const extensionVfxList: ExtensionVisualEffectEntry[] = listExtensionVisualEffects()
  const supportedTargets: StoryVisualEffectTargetType[] =
    effect.type === 'Ext'
      ? [
          ...(extensionVfxList.find(
            (entry: ExtensionVisualEffectEntry): boolean => entry.name === effect.name
          )?.targets ?? ['Stage', 'Screen', 'Model'])
        ]
      : EDITOR_VISUAL_EFFECT_REGISTRY.getSupportedTargets(effect.type)
  const selectedEffectOptionValue: string =
    effect.type === 'Ext' ? `ext:${effect.name}` : effect.type
  const updateEffect = (patch: Partial<VisualEffectData>): void => {
    onValueChange([...path, 'effect'], { ...effect, ...patch })
  }
  // What the snippet places, with the project's default for the package where it sets nothing.
  const effectivePlacement: EffectPlacement | null =
    effect.type === 'Natsume' ? resolveEffectPlacement(effect, assets) : null
  const savedPlacement: EffectPlacement | null =
    effect.type === 'Natsume'
      ? (assets.effects[effect.asset]?.placement ?? DEFAULT_EFFECT_PLACEMENT)
      : null
  const savePlacementAsDefault = (): void => {
    if (effect.type !== 'Natsume' || !effectivePlacement) return
    onSaveEffectPlacement(effect.asset, effectivePlacement)
  }

  return (
    <div className="space-y-5">
      <FieldGroup label={t('editor.effectScope')}>
        <div className="space-y-2">
          <select
            aria-label={t('editor.effectScopeAria')}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
            value={target.type}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
              const type: string = event.currentTarget.value
              if (type === 'Model') {
                const model: string | undefined = modelKeys[0]
                if (model) onValueChange([...path, 'target'], { type: 'Model', model })
                return
              }
              onValueChange([...path, 'target'], { type })
            }}
          >
            {supportedTargets.includes('Stage') && (
              <option value="Stage">{t('editor.effectStageScope')}</option>
            )}
            {supportedTargets.includes('Screen') && (
              <option value="Screen">{t('editor.effectScreenScope')}</option>
            )}
            {supportedTargets.includes('Model') && (
              <option value="Model" disabled={modelKeys.length === 0}>
                {t('editor.effectModelScope')}
              </option>
            )}
          </select>
          {target.type === 'Model' && (
            <select
              aria-label={t('editor.effectTargetModel')}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              value={target.model}
              onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                onValueChange([...path, 'target'], {
                  type: 'Model',
                  model: event.currentTarget.value
                })
              }
            >
              {!assets.models[target.model] && (
                <option value={target.model}>
                  {t('editor.missingAsset', { key: target.model })}
                </option>
              )}
              {modelKeys.map(
                (key: string): JSX.Element => (
                  <option key={key} value={key}>
                    {getAssetOptionLabel(assets, 'models', key)} · {key}
                  </option>
                )
              )}
            </select>
          )}
        </div>
      </FieldGroup>

      <FieldGroup label={t('editor.effectType')}>
        <select
          aria-label={t('editor.effectTypeAria')}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          value={selectedEffectOptionValue}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
            const rawValue: string = event.currentTarget.value
            if (rawValue.startsWith('ext:')) {
              const extName: string = rawValue.slice(4)
              const matched = extensionVfxList.find(
                (entry: ExtensionVisualEffectEntry): boolean => entry.name === extName
              )
              const nextSupportedTargets: StoryVisualEffectTargetType[] = matched
                ? [...matched.targets]
                : ['Stage', 'Screen', 'Model']
              const nextTarget = nextSupportedTargets.includes(target.type)
                ? target
                : defaultEffectTarget(nextSupportedTargets, modelKeys)
              onValueChange(path, {
                ...node.data,
                effect: { type: 'Ext', name: extName, config: {} },
                target: nextTarget
              })
              return
            }
            const nextEffect: VisualEffectData = defaultVisualEffect(rawValue, effectKeys[0])
            const nextSupportedTargets: StoryVisualEffectTargetType[] =
              EDITOR_VISUAL_EFFECT_REGISTRY.getSupportedTargets(nextEffect.type)
            const nextTarget = nextSupportedTargets.includes(target.type)
              ? target
              : defaultEffectTarget(nextSupportedTargets, modelKeys)
            onValueChange(path, { ...node.data, effect: nextEffect, target: nextTarget })
          }}
        >
          <option value="Grayscale">{t('editor.effectGrayscale')}</option>
          <option value="Blur">{t('editor.effectBlur')}</option>
          <option value="OldFilm">{t('editor.effectOldFilm')}</option>
          <option value="CRT">{t('editor.effectCrt')}</option>
          <option value="ColorOverlay">{t('editor.effectColorOverlay')}</option>
          <option value="Hologram" disabled={modelKeys.length === 0}>
            {t('editor.effectHologram')}
          </option>
          <option value="TriangleParticles" disabled={modelKeys.length === 0}>
            {t('editor.effectTriangleParticles')}
          </option>
          <option value="Natsume" disabled={effectKeys.length === 0}>
            {t('editor.effectNatsume')}
          </option>
          {extensionVfxList.length > 0 ? (
            <optgroup label={t('extensions.vfxGroupLabel')}>
              {extensionVfxList.map(
                (entry: ExtensionVisualEffectEntry): JSX.Element => (
                  <option key={entry.name} value={`ext:${entry.name}`}>
                    {entry.description ? `${entry.name} · ${entry.description}` : entry.name}
                  </option>
                )
              )}
            </optgroup>
          ) : null}
          {effect.type === 'Ext' &&
          !extensionVfxList.some(
            (entry: ExtensionVisualEffectEntry): boolean => entry.name === effect.name
          ) ? (
            <option value={`ext:${effect.name}`}>{effect.name}</option>
          ) : null}
        </select>
      </FieldGroup>

      {effect.type === 'Natsume' && (
        <>
          <FieldGroup label={t('editor.effectPackage')}>
            <select
              aria-label={t('editor.effectPackage')}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              value={effect.asset}
              onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                updateEffect({ asset: event.currentTarget.value })
              }
            >
              {!assets.effects[effect.asset] && (
                <option value={effect.asset}>
                  {t('editor.missingAsset', { key: effect.asset })}
                </option>
              )}
              {effectKeys.map(
                (key: string): JSX.Element => (
                  <option key={key} value={key}>
                    {getAssetOptionLabel(assets, 'effects', key)} · {key}
                  </option>
                )
              )}
            </select>
          </FieldGroup>
          <FieldGroup label={t('editor.effectPreset')}>
            <select
              aria-label={t('editor.effectPreset')}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
              value={effect.preset ?? ''}
              onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                updateEffect({
                  preset:
                    event.currentTarget.value === ''
                      ? undefined
                      : (event.currentTarget
                          .value as (typeof NATSUME_PLACEMENT_PRESET_NAMES)[number])
                })
              }
            >
              <option value="">{t('editor.effectPresetPackage')}</option>
              {NATSUME_PLACEMENT_PRESET_NAMES.map(
                (name: (typeof NATSUME_PLACEMENT_PRESET_NAMES)[number]): JSX.Element => (
                  <option key={name} value={name}>
                    {t(NATSUME_PRESET_LABEL_KEYS[name])}
                  </option>
                )
              )}
            </select>
          </FieldGroup>
          <div className="grid grid-cols-2 gap-x-2 gap-y-4">
            <EffectNumberField
              label={t('editor.effectScale')}
              value={effectivePlacement?.scale ?? 1}
              min={0.1}
              max={10}
              step={0.1}
              onChange={(scale: number): void => updateEffect({ scale })}
              onBlur={onInputBlur}
            />
            <FieldGroup label={t('editor.effectSeed')}>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                <NumberInput
                  value={effect.seed}
                  min={0}
                  max={4294967295}
                  step={1}
                  onValueChange={(seed: number): void => updateEffect({ seed: Math.round(seed) })}
                  onBlur={onInputBlur}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-9"
                  aria-label={t('editor.effectSeedRegenerate')}
                  title={t('editor.effectSeedRegenerate')}
                  onClick={(): void => updateEffect({ seed: randomEffectSeed() })}
                >
                  <Shuffle className="size-3.5" />
                </Button>
              </div>
            </FieldGroup>
            <EffectNumberField
              label={t('editor.effectOffsetX')}
              value={effectivePlacement?.offset.x ?? 0}
              min={-2000}
              max={2000}
              step={10}
              onChange={(x: number): void =>
                updateEffect({ offset: { ...effectivePlacement!.offset, x } })
              }
              onBlur={onInputBlur}
            />
            <EffectNumberField
              label={t('editor.effectOffsetY')}
              value={effectivePlacement?.offset.y ?? 0}
              min={-2000}
              max={2000}
              step={10}
              onChange={(y: number): void =>
                updateEffect({ offset: { ...effectivePlacement!.offset, y } })
              }
              onBlur={onInputBlur}
            />
          </div>
          <div className="space-y-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              disabled={isSamePlacement(effectivePlacement, savedPlacement)}
              onClick={savePlacementAsDefault}
            >
              {t('editor.effectSaveDefault')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={
                effect.preset === undefined &&
                effect.scale === undefined &&
                effect.offset === undefined
              }
              onClick={(): void =>
                updateEffect({ preset: undefined, scale: undefined, offset: undefined })
              }
            >
              {t('editor.effectUseDefault')}
            </Button>
            <p className="text-xs leading-5 text-muted-foreground">
              {t('editor.effectSaveDefaultHint')}
            </p>
          </div>
        </>
      )}

      {effect.type === 'Grayscale' && (
        <EffectNumberField
          label={t('editor.grayscaleIntensity')}
          value={effect.intensity}
          min={0}
          max={1}
          step={0.05}
          onChange={(intensity: number): void => updateEffect({ intensity })}
          onBlur={onInputBlur}
        />
      )}

      {effect.type === 'Blur' && (
        <>
          <EffectNumberField
            label={t('editor.blurStrength')}
            value={effect.strength}
            min={0}
            max={32}
            step={0.5}
            onChange={(strength: number): void => updateEffect({ strength })}
            onBlur={onInputBlur}
          />
          <div className="grid grid-cols-2 gap-2">
            <EffectNumberField
              label={t('editor.quality')}
              value={effect.quality}
              min={1}
              max={4}
              step={1}
              onChange={(quality: number): void => updateEffect({ quality: Math.round(quality) })}
              onBlur={onInputBlur}
            />
            <FieldGroup label={t('editor.kernelSize')}>
              <select
                aria-label={t('editor.kernelSizeAria')}
                className="h-9 w-full rounded-md border bg-background px-2 text-sm shadow-xs outline-none"
                value={effect.kernelSize}
                onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                  updateEffect({
                    kernelSize: Number(event.currentTarget.value) as Extract<
                      VisualEffectData,
                      { type: 'Blur' }
                    >['kernelSize']
                  })
                }
              >
                {[5, 7, 9, 11, 13, 15].map(
                  (size: number): JSX.Element => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  )
                )}
              </select>
            </FieldGroup>
          </div>
        </>
      )}

      {effect.type === 'OldFilm' && (
        <EffectNumberGrid
          fields={[
            [t('editor.sepia'), effect.sepia, 'sepia', 0, 1, 0.05],
            [t('editor.noise'), effect.noise, 'noise', 0, 1, 0.05],
            [t('editor.noiseSize'), effect.noiseSize, 'noiseSize', 0, 20, 0.5],
            [t('editor.scratch'), effect.scratch, 'scratch', 0, 1, 0.05],
            [t('editor.scratchDensity'), effect.scratchDensity, 'scratchDensity', 0, 1, 0.05],
            [t('editor.scratchWidth'), effect.scratchWidth, 'scratchWidth', 0, 20, 0.5],
            [t('editor.vignetting'), effect.vignetting, 'vignetting', 0, 1, 0.05],
            [t('editor.vignettingAlpha'), effect.vignettingAlpha, 'vignettingAlpha', 0, 1, 0.05],
            [t('editor.vignettingBlur'), effect.vignettingBlur, 'vignettingBlur', 0, 1, 0.05]
          ]}
          onChange={updateEffect}
          onBlur={onInputBlur}
        />
      )}

      {effect.type === 'CRT' && (
        <>
          <EffectNumberGrid
            fields={[
              [t('editor.curvature'), effect.curvature, 'curvature', 0, 10, 0.1],
              [t('editor.lineWidth'), effect.lineWidth, 'lineWidth', 0, 20, 0.5],
              [t('editor.lineContrast'), effect.lineContrast, 'lineContrast', 0, 1, 0.05],
              [t('editor.noise'), effect.noise, 'noise', 0, 1, 0.05],
              [t('editor.noiseSize'), effect.noiseSize, 'noiseSize', 0, 20, 0.5],
              [t('editor.vignetting'), effect.vignetting, 'vignetting', 0, 1, 0.05],
              [t('editor.vignettingAlpha'), effect.vignettingAlpha, 'vignettingAlpha', 0, 1, 0.05],
              [t('editor.vignettingBlur'), effect.vignettingBlur, 'vignettingBlur', 0, 1, 0.05]
            ]}
            onChange={updateEffect}
            onBlur={onInputBlur}
          />
          <FieldGroup label={t('editor.scanlineDirection')}>
            <div className="flex h-9 items-center justify-between rounded-md border px-3">
              <span className="text-xs text-muted-foreground">
                {effect.verticalLine ? t('editor.vertical') : t('editor.horizontal')}
              </span>
              <Switch
                checked={effect.verticalLine}
                onCheckedChange={(verticalLine: boolean): void => updateEffect({ verticalLine })}
              />
            </div>
          </FieldGroup>
        </>
      )}

      {effect.type === 'ColorOverlay' && (
        <>
          <FieldGroup label={t('editor.overlayColor')}>
            <div className="flex h-9 items-center gap-2 rounded-md border bg-background px-2 shadow-xs">
              <input
                aria-label={t('editor.overlayColor')}
                type="color"
                value={effect.color}
                className="size-5 cursor-pointer border-0 bg-transparent p-0"
                onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                  updateEffect({ color: event.currentTarget.value })
                }
              />
              <span className="font-mono text-xs text-muted-foreground">
                {effect.color.toUpperCase()}
              </span>
            </div>
          </FieldGroup>
          <EffectNumberField
            label={t('editor.overlayIntensity')}
            value={effect.alpha}
            min={0}
            max={1}
            step={0.05}
            onChange={(alpha: number): void => updateEffect({ alpha })}
            onBlur={onInputBlur}
          />
        </>
      )}
    </div>
  )
}

type EffectNumberGridField = readonly [string, number, string, number, number, number]

function EffectNumberGrid({
  fields,
  onChange,
  onBlur
}: {
  fields: readonly EffectNumberGridField[]
  onChange: (patch: Partial<VisualEffectData>) => void
  onBlur: () => void
}): JSX.Element {
  return (
    <div className="grid grid-cols-2 gap-x-2 gap-y-4">
      {fields.map(
        ([label, value, key, min, max, step]: EffectNumberGridField): JSX.Element => (
          <EffectNumberField
            key={key}
            label={label}
            value={value}
            min={min}
            max={max}
            step={step}
            onChange={(nextValue: number): void => onChange({ [key]: nextValue })}
            onBlur={onBlur}
          />
        )
      )}
    </div>
  )
}

function EffectNumberField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  onBlur
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  onBlur: () => void
}): JSX.Element {
  return (
    <FieldGroup label={label}>
      <NumberInput
        value={value}
        min={min}
        max={max}
        step={step}
        onValueChange={onChange}
        onBlur={onBlur}
      />
    </FieldGroup>
  )
}

function defaultVisualEffect(type: string, effectKey?: string): VisualEffectData {
  switch (type) {
    case 'Blur':
      return { type: 'Blur', strength: 8, quality: 2, kernelSize: 5 }
    case 'OldFilm':
      return {
        type: 'OldFilm',
        sepia: 0.3,
        noise: 0.3,
        noiseSize: 1,
        scratch: 0.5,
        scratchDensity: 0.3,
        scratchWidth: 1,
        vignetting: 0.3,
        vignettingAlpha: 1,
        vignettingBlur: 0.3
      }
    case 'CRT':
      return {
        type: 'CRT',
        curvature: 1,
        lineWidth: 1,
        lineContrast: 0.25,
        verticalLine: false,
        noise: 0.3,
        noiseSize: 1,
        vignetting: 0.3,
        vignettingAlpha: 1,
        vignettingBlur: 0.3
      }
    case 'ColorOverlay':
      return { type: 'ColorOverlay', color: '#000000', alpha: 0.5 }
    case 'Hologram':
      return { type: 'Hologram' }
    case 'TriangleParticles':
      return { type: 'TriangleParticles' }
    case 'Natsume':
      if (!effectKey) return { type: 'Grayscale', intensity: 1 }
      return {
        type: 'Natsume',
        asset: effectKey,
        seed: randomEffectSeed()
      }
    default:
      return { type: 'Grayscale', intensity: 1 }
  }
}

function resolveEffectPlacement(
  effect: Extract<VisualEffectData, { type: 'Natsume' }>,
  assets: ProjectAssets
): EffectPlacement {
  const saved: EffectPlacement = assets.effects[effect.asset]?.placement ?? DEFAULT_EFFECT_PLACEMENT
  return {
    preset: effect.preset ?? saved.preset,
    scale: effect.scale ?? saved.scale,
    offset: {
      x: effect.offset?.x ?? saved.offset.x,
      y: effect.offset?.y ?? saved.offset.y
    }
  }
}

function isSamePlacement(a: EffectPlacement | null, b: EffectPlacement | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.preset === b.preset &&
    a.scale === b.scale &&
    a.offset.x === b.offset.x &&
    a.offset.y === b.offset.y
  )
}

function randomEffectSeed(): number {
  return Math.floor(Math.random() * 2 ** 32)
}

function defaultEffectTarget(
  supportedTargets: readonly StoryVisualEffectTargetType[],
  modelKeys: readonly string[]
): Extract<EditorNode, { type: 'ApplyEffect' }>['data']['target'] {
  if (supportedTargets.includes('Model') && modelKeys[0]) {
    return { type: 'Model', model: modelKeys[0] }
  }
  if (supportedTargets.includes('Stage')) return { type: 'Stage' }
  if (supportedTargets.includes('Screen')) return { type: 'Screen' }
  return { type: 'Model', model: '' }
}

function ParameterFields({
  path,
  value,
  onValueChange,
  onInputBlur
}: {
  path: readonly string[]
  value: unknown
  onValueChange: (path: readonly string[], value: unknown, merge?: boolean) => void
  onInputBlur: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const params: ParameterAnimation[] = Array.isArray(value)
    ? value.filter(isParameterAnimation)
    : [defaultParameterAnimation()]

  function updateAt(index: number, patch: Partial<ParameterAnimation>, merge = false): void {
    const next = params.map(
      (param: ParameterAnimation, currentIndex: number): ParameterAnimation =>
        currentIndex === index ? { ...param, ...patch } : param
    )
    onValueChange(path, next, merge)
  }

  return (
    <FieldGroup label={t('editor.parameterAnimation')}>
      <div className="space-y-3">
        {params.map(
          (param: ParameterAnimation, index: number): JSX.Element => (
            <div key={index} className="space-y-2 rounded-md border p-2.5">
              <div className="flex items-center gap-2">
                <Input
                  aria-label={t('editor.parameterId')}
                  className="h-8 font-mono text-xs"
                  value={param.paramId}
                  placeholder="ParamAngleX"
                  onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                    updateAt(index, { paramId: event.currentTarget.value }, true)
                  }
                  onBlur={onInputBlur}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 text-destructive"
                  aria-label={t('editor.deleteParameter')}
                  title={t('editor.deleteParameter')}
                  disabled={params.length === 1}
                  onClick={(): void =>
                    onValueChange(
                      path,
                      params.filter(
                        (_param: ParameterAnimation, currentIndex: number): boolean =>
                          currentIndex !== index
                      )
                    )
                  }
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NumberInput
                  value={param.start}
                  suffix={t('editor.startValue')}
                  onValueChange={(start: number): void => updateAt(index, { start })}
                  onBlur={onInputBlur}
                />
                <NumberInput
                  value={param.end}
                  suffix={t('editor.endValue')}
                  onValueChange={(end: number): void => updateAt(index, { end })}
                  onBlur={onInputBlur}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label={t('editor.curve')}
                  className="h-9 rounded-md border bg-background px-2 text-xs shadow-xs outline-none"
                  value={param.curve}
                  onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                    updateAt(index, {
                      curve: event.currentTarget.value as ParameterAnimation['curve']
                    })
                  }
                >
                  {storyFieldOptions.curves.map(
                    (option): JSX.Element => (
                      <option key={option.value} value={option.value}>
                        {localizeSnippetOptionLabel(option.label)}
                      </option>
                    )
                  )}
                </select>
                <NumberInput
                  value={param.duration}
                  min={0}
                  step={0.1}
                  suffix="s"
                  onValueChange={(duration: number): void => updateAt(index, { duration })}
                  onBlur={onInputBlur}
                />
              </div>
            </div>
          )
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          onClick={(): void => onValueChange(path, [...params, defaultParameterAnimation()])}
        >
          <Layers3 className="size-3.5" />
          {t('editor.addParameter')}
        </Button>
      </div>
    </FieldGroup>
  )
}

type ParameterAnimation = ReturnType<typeof defaultParameterAnimation>

function NumberInput({
  value,
  min,
  max,
  step,
  suffix,
  onValueChange,
  onBlur
}: {
  value: number
  min?: number
  max?: number
  step?: number
  suffix?: string
  onValueChange: (value: number) => void
  onBlur: () => void
}): JSX.Element {
  const editingRef = useRef<boolean>(false)
  const dirtyRef = useRef<boolean>(false)
  const [draft, setDraft] = useState<string>((): string => numberToInputText(value))

  useEffect((): void => {
    if (!editingRef.current) setDraft(numberToInputText(value))
  }, [value])

  function clampValue(nextValue: number): number {
    if (typeof min === 'number' && typeof max === 'number') {
      return Math.min(max, Math.max(min, nextValue))
    }
    if (typeof min === 'number') return Math.max(min, nextValue)
    if (typeof max === 'number') return Math.min(max, nextValue)
    return nextValue
  }

  function commitDraft(): void {
    editingRef.current = false
    if (!dirtyRef.current) {
      setDraft(numberToInputText(value))
      onBlur()
      return
    }
    dirtyRef.current = false
    const nextValue: number = Number(draft)
    if (!draft.trim() || !Number.isFinite(nextValue)) {
      setDraft(numberToInputText(value))
      onBlur()
      return
    }

    const clampedValue: number = clampValue(nextValue)
    setDraft(numberToInputText(clampedValue))
    onValueChange(clampedValue)
    onBlur()
  }

  return (
    <div className="relative min-w-0 w-full">
      <Input
        type="number"
        value={draft}
        min={min}
        max={max}
        step={step ?? 1}
        className={cn('h-9 text-sm', suffix && 'pr-9')}
        onFocus={(): void => {
          editingRef.current = true
          dirtyRef.current = false
        }}
        onChange={(event: ChangeEvent<HTMLInputElement>): void => {
          const nextDraft: string = event.currentTarget.value
          dirtyRef.current = true
          setDraft(nextDraft)
          if (!nextDraft.trim()) return

          const nextValue: number = Number(nextDraft)
          if (Number.isFinite(nextValue)) onValueChange(clampValue(nextValue))
        }}
        onBlur={commitDraft}
      />
      {suffix && (
        <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[10px] text-muted-foreground">
          {suffix}
        </span>
      )}
    </div>
  )
}

function numberToInputText(value: number): string {
  return Number.isFinite(value) ? value.toString() : '0'
}

function FieldGroup({ label, children }: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <div className="min-w-0">
      <FieldLabel label={label} />
      {children}
    </div>
  )
}

function FieldLabel({ label }: { label: string }): JSX.Element {
  return <p className="mb-2 text-xs font-medium text-muted-foreground">{label}</p>
}

function EmptyInspector(): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="flex h-full items-center justify-center px-8 text-center text-sm leading-6 text-muted-foreground">
      {t('editor.emptyInspector')}
    </div>
  )
}

export function EditorAssetInspector({
  assets,
  selectedAsset,
  onModelChange,
  onFileAssetChange,
  onRename,
  onDelete
}: {
  assets: ProjectAssets
  selectedAsset: EditorAssetSelection | null
  onModelChange: (key: string, asset: ModelAsset) => void
  onFileAssetChange: (
    kind: Exclude<ProjectAssetKind, 'models'>,
    key: string,
    asset: BackgroundAsset | VoiceAsset | EffectAsset
  ) => void
  onRename: (selection: EditorAssetSelection, newKey: string) => void
  onDelete: (selection: EditorAssetSelection) => void
}): JSX.Element {
  const { t } = useTranslation()
  if (!selectedAsset) {
    return (
      <aside className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l bg-background">
        <div className="flex h-12 shrink-0 items-center border-b px-4">
          <Save className="mr-2 size-4 text-muted-foreground" />
          <span className="text-sm font-medium">{t('editor.assetProperties')}</span>
        </div>
        <EmptyInspector />
      </aside>
    )
  }

  const asset = assets[selectedAsset.kind][selectedAsset.key]
  if (!asset) {
    return (
      <aside className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l bg-background">
        <div className="flex h-12 shrink-0 items-center border-b px-4">
          <Save className="mr-2 size-4 text-muted-foreground" />
          <span className="text-sm font-medium">{t('editor.assetProperties')}</span>
        </div>
        <EmptyInspector />
      </aside>
    )
  }

  return (
    <aside className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-l bg-background">
      <div className="flex h-12 shrink-0 items-center border-b px-4">
        <Save className="mr-2 size-4 text-muted-foreground" />
        <span className="text-sm font-medium">{t('editor.assetProperties')}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto size-8 text-destructive hover:text-destructive"
          aria-label={t('editor.deleteAsset')}
          title={t('editor.deleteAsset')}
          onClick={(): void => onDelete(selectedAsset)}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin scrollbar-thumb-muted-foreground/25 scrollbar-track-transparent">
        <div className="border-b px-4 py-4">
          <p className="text-xs text-muted-foreground">{localizeAssetKind(selectedAsset.kind)}</p>
          <p className="mt-1 break-all font-mono text-sm font-medium">{selectedAsset.key}</p>
        </div>
        <div className="space-y-5 px-4 py-5">
          <AssetKeyField selection={selectedAsset} onRename={onRename} />
          {selectedAsset.kind === 'models' ? (
            <ModelAssetFields
              asset={asset as ModelAsset}
              onChange={(nextAsset: ModelAsset): void =>
                onModelChange(selectedAsset.key, nextAsset)
              }
            />
          ) : (
            <FileAssetFields
              asset={asset as BackgroundAsset | VoiceAsset | EffectAsset}
              onChange={(nextAsset: BackgroundAsset | VoiceAsset | EffectAsset): void =>
                onFileAssetChange(
                  selectedAsset.kind as Exclude<ProjectAssetKind, 'models'>,
                  selectedAsset.key,
                  nextAsset
                )
              }
            />
          )}
        </div>
      </div>
    </aside>
  )
}

function AssetKeyField({
  selection,
  onRename
}: {
  selection: EditorAssetSelection
  onRename: (selection: EditorAssetSelection, newKey: string) => void
}): JSX.Element {
  const { t } = useTranslation()
  const [keyDraft, setKeyDraft] = useState<string>(selection.key)

  useEffect((): void => {
    setKeyDraft(selection.key)
  }, [selection.key])

  return (
    <FieldGroup label={t('editor.assetKey')}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <Input
          value={keyDraft}
          className="h-9 min-w-0 font-mono text-xs"
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            setKeyDraft(event.currentTarget.value)
          }
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={keyDraft === selection.key}
          onClick={(): void => onRename(selection, keyDraft)}
        >
          {t('common.rename')}
        </Button>
      </div>
    </FieldGroup>
  )
}

function ModelAssetFields({
  asset,
  onChange
}: {
  asset: ModelAsset
  onChange: (asset: ModelAsset) => void
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <>
      <FieldGroup label={t('editor.displayName')}>
        <Input
          value={asset.name ?? ''}
          className="h-9 text-sm"
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            onChange({ ...asset, name: event.currentTarget.value || undefined })
          }
        />
      </FieldGroup>
      <FieldGroup label={t('editor.globalModelId')}>
        <Input
          value={asset.modelId}
          readOnly
          className="h-9 font-mono text-xs text-muted-foreground"
        />
      </FieldGroup>
      <FieldGroup label={t('editor.normalLayoutScale')}>
        <NumberInput
          value={asset.normalScale}
          step={0.1}
          onValueChange={(normalScale: number): void => onChange({ ...asset, normalScale })}
          onBlur={noop}
        />
      </FieldGroup>
      <FieldGroup label={t('editor.threePersonLayoutScale')}>
        <NumberInput
          value={asset.smallScale}
          step={0.1}
          onValueChange={(smallScale: number): void => onChange({ ...asset, smallScale })}
          onBlur={noop}
        />
      </FieldGroup>
      <FieldGroup label={t('editor.anchor')}>
        <NumberInput
          value={asset.anchor}
          step={0.05}
          onValueChange={(anchor: number): void => onChange({ ...asset, anchor })}
          onBlur={noop}
        />
      </FieldGroup>
    </>
  )
}

function FileAssetFields({
  asset,
  onChange
}: {
  asset: BackgroundAsset | VoiceAsset | EffectAsset
  onChange: (asset: BackgroundAsset | VoiceAsset | EffectAsset) => void
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <>
      <FieldGroup label={t('editor.displayName')}>
        <Input
          value={asset.name ?? ''}
          className="h-9 text-sm"
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            onChange({ ...asset, name: event.currentTarget.value })
          }
        />
      </FieldGroup>
      <FieldGroup label={t('editor.projectPath')}>
        <Input
          value={asset.path}
          readOnly
          className="h-9 font-mono text-xs text-muted-foreground"
        />
      </FieldGroup>
    </>
  )
}

function getValueAtPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value
  for (const segment of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

function isPosition(value: unknown): value is { side: string; offset: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.side === 'string' && typeof record.offset === 'number'
}

function isParameterAnimation(value: unknown): value is ParameterAnimation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.paramId === 'string' &&
    typeof record.start === 'number' &&
    typeof record.end === 'number' &&
    typeof record.curve === 'string' &&
    typeof record.duration === 'number'
  )
}

function effectReferenceLabel(story: EditorStory, node: EditorAppliedEffect): string {
  const effectLabel: string = {
    Grayscale: i18n.t('editor.effectGrayscale'),
    Blur: i18n.t('editor.effectBlur'),
    OldFilm: i18n.t('editor.effectOldFilm'),
    CRT: 'CRT',
    ColorOverlay: i18n.t('editor.effectColorOverlay'),
    Hologram: i18n.t('editor.effectHologram'),
    TriangleParticles: i18n.t('editor.effectTriangleParticles'),
    Natsume: i18n.t('editor.effectNatsume'),
    Ext: node.data.effect.type === 'Ext' ? node.data.effect.name : 'Ext'
  }[node.data.effect.type]
  const targetLabel: string =
    node.data.target.type === 'Model'
      ? i18n.t('editor.targetModel', { model: node.data.target.model })
      : node.data.target.type === 'Stage'
        ? i18n.t('editor.targetStage')
        : i18n.t('editor.targetScreen')
  const path: readonly number[] | null = findEditorNodePath(story, node.id)
  const snippetLabel: string = path
    ? i18n.t('editor.snippetPath', {
        path: path.map((index: number): number => index + 1).join('.')
      })
    : i18n.t('editor.unknownSnippet')
  return `${effectLabel} · ${targetLabel} · ${snippetLabel}`
}

function ExtensionSnippetInspector({
  node,
  onUpdateData
}: {
  node: Extract<EditorNode, { type: 'ext' }>
  onUpdateData: (nextData: unknown) => void
}): JSX.Element {
  const { t } = useTranslation()
  const handler = getExtensionSnippetHandler(node.extension, node.name)
  const customMountRef = useRef<HTMLDivElement | null>(null)
  const updateDataRef = useRef<(nextData: unknown) => void>(onUpdateData)
  const nodeRef = useRef<Extract<EditorNode, { type: 'ext' }>>(node)

  useLayoutEffect((): void => {
    updateDataRef.current = onUpdateData
    nodeRef.current = node
  }, [onUpdateData, node])

  useLayoutEffect((): (() => void) => {
    const container: HTMLDivElement | null = customMountRef.current
    if (!container || !handler?.mountInspector) return (): void => undefined
    let cleanup: (() => void) | void
    try {
      cleanup = handler.mountInspector(container, {
        snippet: nodeRef.current,
        updateData: (nextData: unknown): void => updateDataRef.current(nextData)
      })
    } catch {
      // Isolate extension inspector errors.
    }
    return (): void => {
      try {
        if (typeof cleanup === 'function') cleanup()
      } catch {
        // Ignore cleanup errors.
      }
      container.replaceChildren()
    }
  }, [handler, node.id])

  const formattedData: string = useMemo((): string => {
    try {
      return JSON.stringify(node.data ?? {}, null, 2)
    } catch {
      return '{}'
    }
  }, [node.data])

  return (
    <div className="space-y-3">
      {!handler ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-5 text-amber-800 dark:text-amber-200">
          <p className="font-medium">{t('extensions.missingSnippetTitle')}</p>
          <p className="mt-1 opacity-90">{t('extensions.missingSnippetDescription')}</p>
        </div>
      ) : null}
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">
          {t('extensions.extensionIdLabel')}
        </p>
        <p className="rounded-md border bg-muted/30 px-2.5 py-1.5 font-mono text-xs">
          {node.extension}
        </p>
      </div>
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">
          {t('extensions.snippetNameLabel')}
        </p>
        <p className="rounded-md border bg-muted/30 px-2.5 py-1.5 font-mono text-xs">{node.name}</p>
      </div>
      {handler?.mountInspector ? (
        <div ref={customMountRef} data-ext-inspector={handler.qualifiedName} />
      ) : (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">
            {t('extensions.preservedDataLabel')}
          </p>
          <pre className="max-h-60 overflow-auto rounded-md border bg-muted/30 p-2.5 font-mono text-[11px] leading-5">
            {formattedData}
          </pre>
        </div>
      )}
    </div>
  )
}

function noop(): void {}
