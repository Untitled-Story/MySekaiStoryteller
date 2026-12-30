import BaseSnippet from '@/story/snippets/BaseSnippet'
import type { SnippetByType } from '@/story/types'

export default class ChangeBackgroundSnippet extends BaseSnippet<
  SnippetByType<'ChangeBackground'>
> {
  protected async handle(): Promise<void> {
    await this.runtime.scene.setBackground(this.snippet.data.background)
  }
}
