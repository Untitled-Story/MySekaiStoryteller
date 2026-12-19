import assert from 'node:assert/strict'
import test from 'node:test'
import {
  renameAssetReferences,
  selectionAfterRemoval,
  type EditorNode,
  type EditorStory
} from '../editorDocument'

// Only ids and the Parallel nesting matter to the selection rules, so the snippets carry nothing else.
function leaf(id: string): EditorNode {
  return { id, type: 'Talk' } as unknown as EditorNode
}

function parallel(id: string, snippets: EditorNode[]): EditorNode {
  return { id, type: 'Parallel', snippets } as unknown as EditorNode
}

function storyOf(snippets: EditorNode[]): EditorStory {
  return { snippets } as unknown as EditorStory
}

test('renames asset references inside nested Parallel snippets', () => {
  const talk: EditorNode = {
    id: 'talk',
    type: 'Talk',
    data: { voice: 'old-voice', model: 'model', text: 'line' }
  } as unknown as EditorNode
  const story: EditorStory = storyOf([parallel('parallel', [talk])])

  const renamed: EditorStory = renameAssetReferences(story, 'voices', 'old-voice', 'new-voice')
  const nestedTalk = (renamed.snippets[0] as unknown as { snippets: EditorNode[] }).snippets[0] as
    | { data: { voice: string } }
    | undefined

  assert.equal(nestedTalk?.data.voice, 'new-voice')
})

test('moves to the next sibling when the selected snippet is removed', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c')])
  assert.equal(selectionAfterRemoval(story, ['b'], 'b'), 'c')
  assert.equal(selectionAfterRemoval(story, ['a'], 'a'), 'b')
})

test('falls back to the previous sibling when the removed snippet is last', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c')])
  assert.equal(selectionAfterRemoval(story, ['c'], 'c'), 'b')
})

test('keeps the selection when it is outside the removed subtree', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), parallel('p', [leaf('x')])])
  assert.equal(selectionAfterRemoval(story, ['b'], 'a'), 'a')
  assert.equal(selectionAfterRemoval(story, ['b'], 'x'), 'x')
})

test('selects nothing when nothing was selected', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b')])
  assert.equal(selectionAfterRemoval(story, ['a'], null), null)
})

test('removing a Parallel snippet moves a selection inside it to the Parallel neighbour', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x'), leaf('y')]), leaf('c')])
  assert.equal(selectionAfterRemoval(story, ['p'], 'p'), 'c')
  assert.equal(selectionAfterRemoval(story, ['p'], 'y'), 'c')
})

test('uses siblings inside a Parallel snippet before the Parallel itself', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x'), leaf('y'), leaf('z')]), leaf('c')])
  assert.equal(selectionAfterRemoval(story, ['x'], 'x'), 'y')
  assert.equal(selectionAfterRemoval(story, ['z'], 'z'), 'y')
})

test('falls back to the parent when the removed snippet was the only child', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x')])])
  assert.equal(selectionAfterRemoval(story, ['x'], 'x'), 'p')
})

test('falls back to the inner Parallel when the only child of a nested Parallel is removed', () => {
  const story: EditorStory = storyOf([parallel('q', [parallel('p', [leaf('x')])])])
  assert.equal(selectionAfterRemoval(story, ['x'], 'x'), 'p')
  assert.equal(selectionAfterRemoval(story, ['p'], 'x'), 'q')
})

test('keeps a selection that does not exist in the story', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b')])
  assert.equal(selectionAfterRemoval(story, ['a'], 'missing'), 'missing')
})

test('selects nothing when the only snippet is removed', () => {
  const story: EditorStory = storyOf([leaf('a')])
  assert.equal(selectionAfterRemoval(story, ['a'], 'a'), null)
})

test('keeps the selection when the removed id is not in the story', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b')])
  assert.equal(selectionAfterRemoval(story, ['missing'], 'a'), 'a')
})

test('removing several snippets selects the next one that survives', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d')])
  assert.equal(selectionAfterRemoval(story, ['b', 'c'], 'b'), 'd')
  assert.equal(selectionAfterRemoval(story, ['a', 'c'], 'a'), 'b')
})

test('removing the last snippets selects the nearest one before them that survives', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c'), leaf('d')])
  assert.equal(selectionAfterRemoval(story, ['c', 'd'], 'c'), 'b')
  assert.equal(selectionAfterRemoval(story, ['b', 'c', 'd'], 'd'), 'a')
})

test('removing every child of a Parallel snippet selects the Parallel snippet', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x'), leaf('y')])])
  assert.equal(selectionAfterRemoval(story, ['x', 'y'], 'x'), 'p')
})

test('the neighbour is found for the removed snippet that held the selection', () => {
  const story: EditorStory = storyOf([
    leaf('a'),
    parallel('p', [leaf('x'), leaf('y'), leaf('z')]),
    leaf('c')
  ])
  assert.equal(selectionAfterRemoval(story, ['a', 'y'], 'y'), 'z')
  assert.equal(selectionAfterRemoval(story, ['a', 'y'], 'a'), 'p')
})

test('a snippet removed together with its Parallel parent counts as part of the parent', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x')]), leaf('c')])
  assert.equal(selectionAfterRemoval(story, ['p', 'x'], 'x'), 'c')
})

test('a selection outside every removed snippet is kept when several are removed', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c')])
  assert.equal(selectionAfterRemoval(story, ['b', 'c'], 'a'), 'a')
})
