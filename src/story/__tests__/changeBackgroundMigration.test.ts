import assert from 'node:assert/strict'
import test from 'node:test'
import { LeafSnippetSchema, StorySchema, type LeafSnippetData, type StoryData } from '../schema'
import { reduceStory } from '../reduceStory'
import type { StorySceneState } from '../state'

test('StorySchema idempotently migrates legacy ChangeBackgroundImage snippets to ChangeBackground', (): void => {
  const legacyStory: Record<string, unknown> = {
    version: 1,
    snippets: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'ChangeBackgroundImage',
        delay: 0,
        data: { background: 'stage-day' }
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        type: 'Parallel',
        delay: 0,
        snippets: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            type: 'ChangeBackgroundImage',
            delay: 0,
            data: { background: 'stage-night' }
          }
        ]
      }
    ]
  }

  const parsedOnce: StoryData = StorySchema.parse(legacyStory)
  assert.equal(parsedOnce.snippets[0].type, 'ChangeBackground')
  if (parsedOnce.snippets[0].type === 'ChangeBackground') {
    assert.equal(parsedOnce.snippets[0].data.background, 'stage-day')
  }
  assert.equal(parsedOnce.snippets[1].type, 'Parallel')
  if (parsedOnce.snippets[1].type === 'Parallel') {
    assert.equal(parsedOnce.snippets[1].snippets[0].type, 'ChangeBackground')
    if (parsedOnce.snippets[1].snippets[0].type === 'ChangeBackground') {
      assert.equal(parsedOnce.snippets[1].snippets[0].data.background, 'stage-night')
    }
  }

  // Re-parsing the migrated output is strictly idempotent.
  const parsedTwice: StoryData = StorySchema.parse(parsedOnce)
  assert.deepEqual(parsedTwice, parsedOnce)

  const state: StorySceneState = reduceStory(parsedOnce)
  assert.equal(state.backgroundKey, 'stage-night')
})

test('LeafSnippetSchema idempotently migrates ChangeBackgroundImage to ChangeBackground', (): void => {
  const migrated: LeafSnippetData = LeafSnippetSchema.parse({
    type: 'ChangeBackgroundImage',
    delay: 0,
    data: { background: 'loop-video' }
  })
  assert.equal(migrated.type, 'ChangeBackground')
  if (migrated.type === 'ChangeBackground') {
    assert.equal(migrated.data.background, 'loop-video')
  }

  const reParsed: LeafSnippetData = LeafSnippetSchema.parse(migrated)
  assert.deepEqual(reParsed, migrated)
})
