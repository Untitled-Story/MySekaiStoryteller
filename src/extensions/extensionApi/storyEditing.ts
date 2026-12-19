import { normalizeStoryIds } from '@/story/document'
import type { IdentifiedSnippetData, IdentifiedStoryData, SnippetInput, StoryInput } from '@/story'
import type { StoryEditBuilder } from '../types'

function collectSnippetIds(snippets: readonly IdentifiedSnippetData[], target: Set<string>): void {
  for (const snippet of snippets) {
    target.add(snippet.id)
    if (snippet.type === 'Parallel') {
      collectSnippetIds(snippet.snippets, target)
    }
  }
}

function deduplicateSnippetTree(
  snippet: IdentifiedSnippetData,
  usedIds: Set<string>
): IdentifiedSnippetData {
  let id: string = snippet.id
  while (usedIds.has(id)) {
    id = crypto.randomUUID()
  }
  usedIds.add(id)
  if (snippet.type === 'Parallel') {
    return {
      ...snippet,
      id,
      snippets: snippet.snippets.map(
        (child: IdentifiedSnippetData): IdentifiedSnippetData =>
          deduplicateSnippetTree(child, usedIds)
      )
    }
  }
  return id === snippet.id ? snippet : { ...snippet, id }
}

export function createStoryEditBuilder(
  initial: IdentifiedStoryData
): StoryEditBuilder & { dirty: boolean } {
  let current: IdentifiedStoryData = structuredClone(initial)
  let dirty = false

  const normalizeUniqueSnippet = (snippet: SnippetInput): IdentifiedSnippetData => {
    const usedIds = new Set<string>()
    collectSnippetIds(current.snippets, usedIds)
    const normalized: IdentifiedSnippetData = normalizeStoryIds({
      version: 1,
      snippets: [snippet]
    }).snippets[0]
    return deduplicateSnippetTree(normalized, usedIds)
  }

  const mutateParallel = (
    parallelId: string,
    mutateChildren: (children: readonly IdentifiedSnippetData[]) => IdentifiedSnippetData[] | null
  ): boolean => {
    let changed = false
    const visit = (snippets: readonly IdentifiedSnippetData[]): IdentifiedSnippetData[] => {
      let listChanged = false
      const next = snippets.map((snippet): IdentifiedSnippetData => {
        if (snippet.id === parallelId && snippet.type === 'Parallel') {
          const children = mutateChildren(snippet.snippets)
          if (children === null) return snippet
          changed = true
          listChanged = true
          return { ...snippet, snippets: children }
        }
        if (snippet.type !== 'Parallel') return snippet
        const children = visit(snippet.snippets)
        if (children === snippet.snippets) return snippet
        listChanged = true
        return { ...snippet, snippets: children }
      })
      return listChanged ? next : (snippets as IdentifiedSnippetData[])
    }

    const snippets = visit(current.snippets)
    if (changed) {
      current = { ...current, snippets }
      dirty = true
    }
    return changed
  }

  return {
    get story(): IdentifiedStoryData {
      return current
    },
    get dirty(): boolean {
      return dirty
    },
    append(snippet: SnippetInput): string {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      current = { ...current, snippets: [...current.snippets, normalized] }
      dirty = true
      return normalized.id
    },
    insertAt(index: number, snippet: SnippetInput): string {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      const clamped: number = Math.max(0, Math.min(index, current.snippets.length))
      const next: IdentifiedSnippetData[] = [...current.snippets]
      next.splice(clamped, 0, normalized)
      current = { ...current, snippets: next }
      dirty = true
      return normalized.id
    },
    update(
      snippetId: string,
      updater: (node: IdentifiedSnippetData) => IdentifiedSnippetData
    ): boolean {
      let updated = false
      const visit = (list: readonly IdentifiedSnippetData[]): IdentifiedSnippetData[] =>
        list.map((item: IdentifiedSnippetData): IdentifiedSnippetData => {
          if (item.id === snippetId) {
            updated = true
            return updater(item)
          }
          if (item.type === 'Parallel') {
            return { ...item, snippets: visit(item.snippets) }
          }
          return item
        })
      const nextSnippets = visit(current.snippets)
      if (updated) {
        current = { ...current, snippets: nextSnippets }
        dirty = true
      }
      return updated
    },
    remove(snippetId: string): boolean {
      let removed = false
      const visit = (list: readonly IdentifiedSnippetData[]): IdentifiedSnippetData[] => {
        const out: IdentifiedSnippetData[] = []
        for (const item of list) {
          if (item.id === snippetId) {
            removed = true
            continue
          }
          if (item.type === 'Parallel') {
            out.push({ ...item, snippets: visit(item.snippets) })
          } else {
            out.push(item)
          }
        }
        return out
      }
      const nextSnippets = visit(current.snippets)
      if (removed) {
        current = { ...current, snippets: nextSnippets }
        dirty = true
      }
      return removed
    },
    appendToParallel(parallelId: string, snippet: SnippetInput): string | null {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      const changed: boolean = mutateParallel(parallelId, (children) => [...children, normalized])
      return changed ? normalized.id : null
    },
    insertIntoParallelAt(parallelId: string, index: number, snippet: SnippetInput): string | null {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      const changed: boolean = mutateParallel(parallelId, (children) => {
        const insertionIndex: number = Number.isFinite(index)
          ? Math.max(0, Math.min(Math.trunc(index), children.length))
          : children.length
        const next: IdentifiedSnippetData[] = [...children]
        next.splice(insertionIndex, 0, normalized)
        return next
      })
      return changed ? normalized.id : null
    },
    updateInParallel(
      parallelId: string,
      snippetId: string,
      updater: (snippet: IdentifiedSnippetData) => IdentifiedSnippetData
    ): boolean {
      return mutateParallel(parallelId, (children) => {
        const index: number = children.findIndex((snippet) => snippet.id === snippetId)
        if (index < 0) return null
        const next: IdentifiedSnippetData[] = [...children]
        next[index] = updater(next[index])
        return next
      })
    },
    removeFromParallel(parallelId: string, snippetId: string): boolean {
      return mutateParallel(parallelId, (children) => {
        const next: IdentifiedSnippetData[] = children.filter(
          (snippet): boolean => snippet.id !== snippetId
        )
        return next.length === children.length ? null : next
      })
    },
    replaceStory(nextStory: StoryInput | IdentifiedStoryData): void {
      current = normalizeStoryIds(nextStory)
      dirty = true
    }
  }
}

export function storyUsesExtension(
  snippets: readonly IdentifiedSnippetData[],
  extensionId: string
): boolean {
  const prefix = `ext.${extensionId}/`
  for (const snippet of snippets) {
    if (snippet.type === 'ext' && snippet.extension === extensionId) return true
    if (
      snippet.type === 'ApplyEffect' &&
      snippet.data.effect.type === 'Ext' &&
      snippet.data.effect.name.startsWith(prefix)
    ) {
      return true
    }
    if (snippet.type === 'Parallel' && storyUsesExtension(snippet.snippets, extensionId)) {
      return true
    }
  }
  return false
}
