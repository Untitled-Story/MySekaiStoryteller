import BaseSnippet from '@/story/snippets/BaseSnippet'
import type { SnippetByType } from '@/story/types'
import { formatExtensionSnippetKey, getExtensionSnippetHandler } from '@/story/extensionHooks'
import { logger } from '@/lib/logger'

export default class ExtensionSnippet extends BaseSnippet<SnippetByType<'ext'>> {
  protected async handle(): Promise<void> {
    const handler = getExtensionSnippetHandler(this.snippet.extension, this.snippet.name)
    if (!handler) {
      logger.warn('story.ext_snippet_missing', {
        key: formatExtensionSnippetKey(this.snippet.extension, this.snippet.name),
        extension: this.snippet.extension,
        name: this.snippet.name
      })
      return
    }
    await handler.run({
      snippet: this.snippet,
      runtime: this.runtime,
      signal: this.signal,
      path: this.path
    })
  }
}
