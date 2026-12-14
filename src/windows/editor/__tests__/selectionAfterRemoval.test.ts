import assert from 'node:assert/strict'
import test from 'node:test'
import { selectionAfterRemoval, type EditorNode, type EditorStory } from '../editorDocument'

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

test('moves to the next sibling when the selected snippet is removed', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c')])
  assert.equal(selectionAfterRemoval(story, 'b', 'b'), 'c')
  assert.equal(selectionAfterRemoval(story, 'a', 'a'), 'b')
})

test('falls back to the previous sibling when the removed snippet is last', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), leaf('c')])
  assert.equal(selectionAfterRemoval(story, 'c', 'c'), 'b')
})

test('keeps the selection when it is outside the removed subtree', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b'), parallel('p', [leaf('x')])])
  assert.equal(selectionAfterRemoval(story, 'b', 'a'), 'a')
  assert.equal(selectionAfterRemoval(story, 'b', 'x'), 'x')
})

test('selects nothing when nothing was selected', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b')])
  assert.equal(selectionAfterRemoval(story, 'a', null), null)
})

test('removing a Parallel snippet moves a selection inside it to the Parallel neighbour', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x'), leaf('y')]), leaf('c')])
  assert.equal(selectionAfterRemoval(story, 'p', 'p'), 'c')
  assert.equal(selectionAfterRemoval(story, 'p', 'y'), 'c')
})

test('uses siblings inside a Parallel snippet before the Parallel itself', () => {
  const story: EditorStory = storyOf([parallel('p', [leaf('x'), leaf('y'), leaf('z')]), leaf('c')])
  assert.equal(selectionAfterRemoval(story, 'x', 'x'), 'y')
  assert.equal(selectionAfterRemoval(story, 'z', 'z'), 'y')
})

test('falls back to the parent when the removed snippet was the only child', () => {
  const story: EditorStory = storyOf([leaf('a'), parallel('p', [leaf('x')])])
  assert.equal(selectionAfterRemoval(story, 'x', 'x'), 'p')
})

test('falls back to the inner Parallel when the only child of a nested Parallel is removed', () => {
  const story: EditorStory = storyOf([parallel('q', [parallel('p', [leaf('x')])])])
  assert.equal(selectionAfterRemoval(story, 'x', 'x'), 'p')
  assert.equal(selectionAfterRemoval(story, 'p', 'x'), 'q')
})

test('keeps a selection that does not exist in the story', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b')])
  assert.equal(selectionAfterRemoval(story, 'a', 'missing'), 'missing')
})

test('selects nothing when the only snippet is removed', () => {
  const story: EditorStory = storyOf([leaf('a')])
  assert.equal(selectionAfterRemoval(story, 'a', 'a'), null)
})

test('keeps the selection when the removed id is not in the story', () => {
  const story: EditorStory = storyOf([leaf('a'), leaf('b')])
  assert.equal(selectionAfterRemoval(story, 'missing', 'a'), 'a')
})
