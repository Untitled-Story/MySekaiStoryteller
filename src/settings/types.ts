import type { OnboardingSettings } from '@/onboarding/types'
export type SystemTheme = 'light' | 'dark'

export type AppLanguage = 'system' | 'zh-CN' | 'zh-HK' | 'en' | 'ja'

export type AppearanceSettings = {
  followSystem: boolean
  manualTheme: SystemTheme
}

export type PlaybackSettings = {
  memorySizeMb: number
  renderPrecision: RenderPrecision
  font: PlaybackFontSettings
  /** Gently floats static portraits up and down so they do not stand perfectly still. */
  idleFloat: boolean
  /** Moves a model's mouth along with a line that has no voice. */
  textLipSync: boolean
}

export type RenderPrecision = number | 'Auto'

export type PlaybackFontSettings =
  | {
      source: 'default'
    }
  | {
      source: 'data'
      family: string
      path: string
    }

export type ShortcutBinding = {
  key: string
  primary: boolean
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

/** The modifier keys held while clicking, for actions that have no key of their own. */
export type ClickModifierBinding = {
  primary: boolean
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

export type ShortcutSettings = {
  editor: {
    save: ShortcutBinding
    undo: ShortcutBinding
    redo: ShortcutBinding
    /** Held while clicking a snippet to select everything from the last one picked up to it. */
    rangeSelect: ClickModifierBinding
  }
  player: {
    reload: ShortcutBinding
    enterFullscreen: ShortcutBinding
    exitFullscreen: ShortcutBinding
    close: ShortcutBinding
  }
}

export type InteractionSettings = {
  fullscreenMode: boolean
}

export type ExportSettings = {
  ffmpegPath?: string
}

export type UpdateSettings = {
  autoCheck: boolean
  lastCheckedAt: number
  skippedVersion?: string
}

export type AgreementSettings = {
  /** The version of the agreement that was accepted; absent until one is. */
  acceptedVersion?: string
  /** Unix timestamp (ms) of the acceptance. */
  acceptedAt: number
}

export type AppSettings = {
  language: AppLanguage
  appearance: AppearanceSettings
  playback: PlaybackSettings
  shortcuts: ShortcutSettings
  onboarding: OnboardingSettings
  agreement: AgreementSettings
  interaction: InteractionSettings
  export?: ExportSettings
  updates: UpdateSettings
  developerMode: boolean
  workspaceDir?: string
}
