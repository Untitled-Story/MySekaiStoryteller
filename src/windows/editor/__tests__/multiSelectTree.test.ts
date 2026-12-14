import assert from 'node:assert/strict'
import test from 'node:test'
import type { FlatTreeNode } from '../editorCatalog'
import {
  duplicateSnippetSubtrees,
  normalizeSnippetRoots,
  removeSnippetSubtrees,
  type EditorNode,
  type EditorStory
} from '../editorDocument'
import {
  dragSourceIds,
  isInvalidBatchDropTarget,
  moveSnippetSubtrees,
  resolveContextMoves
} from '../editorTree'

// Only ids and the Parallel nesting matter to these operations, so snippets carry nothing else.
function leaf(id: string): EditorNode {
  return { id, type: 'Talk' } as unknown as EditorNode
}

function parallel(id: string, snippets: EditorNode[]): EditorNode {
  return { id, type: 'Parallel', snippets } as unknown as EditorNode
}

function storyOf(snippets: EditorNode[]): EditorStory {
  return { snippets } as unknown as EditorStory
}

/** The ids of a list of snippets, with a Parallel snippet's children in brackets. */
function shape(nodes: readonly EditorNode[]): string {
  return nodes
    .map((node: EditorNode): string =>
      node.type === 'Parallel' ? `${node.id}[${shape(node.snippets)}]` : node.id
    )
    .join(' ')
}

function flatten(story: EditorStory): FlatTreeNode[] {
  const result: FlatTreeNode[] = []
  function visit(nodes: readonly EditorNode[], depth: number, parentPath: readonly number[]): void {
    nodes.forEach((node: EditorNode, index: number): void => {
      const path: readonly number[] = [...parentPath, index]
      result.push({
        node,
        depth,
        path,
        childCount: node.type === 'Parallel' ? node.snippets.length : 0
      })
      if (node.type === 'Parallel') visit(node.snippets, depth + 1, path)
    })
  }
  visit(story.snippets, 0, [])
  return result
}

test('normalizeSnippetRoots keeps only snippets that are not inside another selected one', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x'), leaf('y')]), leaf('c')])
  const roots: string[] = normalizeSnippetRoots(story, ['x', 'p', 'c', 'missing']).map(
    (node: EditorNode): string => node.id
  )
  assert.deepEqual(roots, ['p', 'c'])
})

test('moving several snippets puts them together, in document order, before the target', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d'), leaf('e')])
  const moved: EditorStory | null = moveSnippetSubtrees(story, ['d', 'b'], 'e', 'before')
  assert.equal(shape(moved?.snippets ?? []), 'a c b d e')
})

test('moving several snippets after a target skips the ones that move with it', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d')])
  const moved: EditorStory | null = moveSnippetSubtrees(story, ['b', 'c'], 'b', 'after')
  assert.equal(moved, null)
  const toEnd: EditorStory | null = moveSnippetSubtrees(story, ['a', 'b'], 'd', 'after')
  assert.equal(shape(toEnd?.snippets ?? []), 'c d a b')
})

test('several snippets can be moved into a Parallel snippet at once', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), parallel('p', [leaf('x')])])
  const moved: EditorStory | null = moveSnippetSubtrees(story, ['a', 'b'], 'p', 'inside')
  assert.equal(shape(moved?.snippets ?? []), 'c p[x a b]')
})

test('snippets from different parents keep their document order when moved together', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x'), leaf('y')]), leaf('a'), leaf('b')])
  const moved: EditorStory | null = moveSnippetSubtrees(story, ['b', 'y'], 'a', 'before')
  assert.equal(shape(moved?.snippets ?? []), 'p[x] y b a')
})

test('selecting a Parallel snippet and one of its children moves only the Parallel snippet', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x'), leaf('y')]), leaf('a'), leaf('b')])
  const moved: EditorStory | null = moveSnippetSubtrees(story, ['x', 'p'], 'b', 'after')
  assert.equal(shape(moved?.snippets ?? []), 'a b p[x y]')
})

test('a move into one of the moving snippets, or onto one of them, is refused', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x')]), leaf('a'), leaf('b')])
  assert.equal(moveSnippetSubtrees(story, ['p', 'a'], 'x', 'before'), null)
  assert.equal(moveSnippetSubtrees(story, ['p', 'a'], 'p', 'inside'), null)
  assert.equal(moveSnippetSubtrees(story, ['p', 'a'], 'a', 'after'), null)
  assert.equal(moveSnippetSubtrees(story, ['a'], 'b', 'inside'), null)
  assert.equal(moveSnippetSubtrees(story, [], 'b', 'after'), null)
})

test('removing several snippets removes each root with everything inside it', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x'), leaf('y')]), leaf('c')])
  const removed: EditorStory = removeSnippetSubtrees(story, ['x', 'p', 'c'])
  assert.equal(shape(removed.snippets), 'a')
  assert.equal(removeSnippetSubtrees(story, ['missing']), story)
})

test('duplicating several snippets copies them as one block after the last of them', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d')])
  const result = duplicateSnippetSubtrees(story, ['c', 'b'])
  assert.ok(result)
  const [copyB, copyC] = result.duplicatedIds
  assert.equal(result.duplicatedIds.length, 2)
  assert.deepEqual(
    result.story.snippets.map((node: EditorNode): string => node.id),
    ['a', 'b', 'c', copyB, copyC, 'd']
  )
  for (const id of result.duplicatedIds) assert.ok(!['a', 'b', 'c', 'd'].includes(id))
  assert.equal(duplicateSnippetSubtrees(story, ['missing']), null)
})

test('snippets that are not next to each other are still copied as one run', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d')])
  const result = duplicateSnippetSubtrees(story, ['a', 'c'])
  assert.ok(result)
  const [copyA, copyC] = result.duplicatedIds
  assert.deepEqual(
    result.story.snippets.map((node: EditorNode): string => node.id),
    ['a', 'b', 'c', copyA, copyC, 'd']
  )
})

test('each list gets its own block, and the returned ids follow document order', () => {
  const story: EditorStory = storyOf([
    leaf('a'),
    parallel('p', [leaf('x'), leaf('y'), leaf('z')]),
    leaf('c')
  ])
  const result = duplicateSnippetSubtrees(story, ['z', 'a', 'y'])
  assert.ok(result)
  const [copyA, copyY, copyZ] = result.duplicatedIds
  const top: string[] = result.story.snippets.map((node: EditorNode): string => node.id)
  assert.deepEqual(top, ['a', copyA, 'p', 'c'])
  const inside: EditorNode = result.story.snippets[2]
  assert.equal(inside.type, 'Parallel')
  if (inside.type === 'Parallel') {
    assert.deepEqual(
      inside.snippets.map((node: EditorNode): string => node.id),
      ['x', 'y', 'z', copyY, copyZ]
    )
  }
})

test('a selected Parallel snippet is copied once, with its children', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x'), leaf('y')]), leaf('c')])
  const result = duplicateSnippetSubtrees(story, ['x', 'p'])
  assert.ok(result)
  assert.equal(result.duplicatedIds.length, 1)
  assert.equal(result.story.snippets.length, 3)
  const copy: EditorNode = result.story.snippets[1]
  assert.equal(copy.id, result.duplicatedIds[0])
  assert.equal(copy.type, 'Parallel')
  if (copy.type === 'Parallel') {
    assert.equal(copy.snippets.length, 2)
    assert.ok(!['x', 'y'].includes(copy.snippets[0].id))
  }
})

test('a copied RemoveEffect removes the copied effect, not the original', () => {
  const apply: EditorNode = {
    id: 'apply',
    type: 'ApplyEffect',
    data: { effectId: 'fx' }
  } as unknown as EditorNode
  const remove: EditorNode = {
    id: 'remove',
    type: 'RemoveEffect',
    data: { effectId: 'fx' }
  } as unknown as EditorNode
  const story: EditorStory = storyOf([apply, leaf('a'), remove])
  const result = duplicateSnippetSubtrees(story, ['apply', 'remove'])
  assert.ok(result)
  const [copyApply, copyRemove] = result.story.snippets.slice(3)
  assert.equal(copyApply.type, 'ApplyEffect')
  assert.equal(copyRemove.type, 'RemoveEffect')
  const appliedId: string = (copyApply as unknown as { data: { effectId: string } }).data.effectId
  const removedId: string = (copyRemove as unknown as { data: { effectId: string } }).data.effectId
  assert.notEqual(appliedId, 'fx')
  assert.equal(removedId, appliedId)
})

test('menu moves of a selected snippet step over the rest of the selection', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d'), leaf('e')])
  const nodes: FlatTreeNode[] = flatten(story)
  const selected: ReadonlySet<string> = new Set(['b', 'c'])
  const moves = resolveContextMoves(nodes, nodes[1], selected)
  assert.deepEqual(moves.up, { nodeId: 'a', placement: 'before' })
  assert.deepEqual(moves.down, { nodeId: 'd', placement: 'after' })

  const alone = resolveContextMoves(nodes, nodes[1])
  assert.deepEqual(alone.down, { nodeId: 'c', placement: 'after' })
  const notSelected = resolveContextMoves(nodes, nodes[3], selected)
  assert.deepEqual(notSelected.up, { nodeId: 'c', placement: 'before' })
})

test('a selection that fills the list to its end has nowhere to move down', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c')])
  const nodes: FlatTreeNode[] = flatten(story)
  const moves = resolveContextMoves(nodes, nodes[1], new Set(['b', 'c']))
  assert.equal(moves.down, null)
  assert.deepEqual(moves.up, { nodeId: 'a', placement: 'before' })
})

test('dragging a selected snippet moves the whole selection, an unselected one moves alone', () => {
  const selected: ReadonlySet<string> = new Set(['a', 'b'])
  assert.deepEqual([...dragSourceIds(selected, 'b')], ['a', 'b'])
  assert.deepEqual([...dragSourceIds(selected, 'c')], ['c'])
})

test('a drop onto a moving snippet or into its subtree is invalid', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x')]), leaf('a'), leaf('b')])
  const nodes: FlatTreeNode[] = flatten(story)
  const byId = (id: string): FlatTreeNode =>
    nodes.find((candidate: FlatTreeNode): boolean => candidate.node.id === id) as FlatTreeNode
  const sources: ReadonlySet<string> = new Set(['p', 'a'])
  assert.equal(isInvalidBatchDropTarget(byId('p'), nodes, sources), true)
  assert.equal(isInvalidBatchDropTarget(byId('a'), nodes, sources), true)
  assert.equal(isInvalidBatchDropTarget(byId('x'), nodes, sources), true)
  assert.equal(isInvalidBatchDropTarget(byId('b'), nodes, sources), false)
  assert.equal(isInvalidBatchDropTarget(byId('p'), nodes, new Set(['a'])), false)
})

test('a row inside a selected Parallel snippet has no menu moves of its own', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x'), leaf('y')]), leaf('c')])
  const nodes: FlatTreeNode[] = flatten(story)
  const child: FlatTreeNode = nodes.find(
    (candidate: FlatTreeNode): boolean => candidate.node.id === 'y'
  ) as FlatTreeNode
  const moves = resolveContextMoves(nodes, child, new Set(['p', 'y']))
  assert.deepEqual(moves, { up: null, down: null, indent: null, outdent: null })

  const free = resolveContextMoves(nodes, child, new Set(['y']))
  assert.deepEqual(free.up, { nodeId: 'x', placement: 'before' })
})

test('snippets move between nested Parallel snippets', () => {
  const story: EditorStory = storyOf([
    leaf('a'),
    parallel('outer', [parallel('inner', [leaf('x')]), leaf('y')]),
    leaf('c')
  ])
  const into: EditorStory | null = moveSnippetSubtrees(story, ['a', 'c'], 'inner', 'inside')
  assert.equal(shape(into?.snippets ?? []), 'outer[inner[x a c] y]')

  const out: EditorStory | null = moveSnippetSubtrees(story, ['x', 'y'], 'c', 'before')
  assert.equal(shape(out?.snippets ?? []), 'a outer[inner[]] x y c')
})

test('moving after a target inside a Parallel skips a moving sibling that follows it', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x'), leaf('y'), leaf('z')]), leaf('c')])
  const moved: EditorStory | null = moveSnippetSubtrees(story, ['y', 'c'], 'x', 'after')
  assert.equal(shape(moved?.snippets ?? []), 'p[x y c z]')
})
