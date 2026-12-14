import pomolaEnglish from '../../POMOLA.md?raw'
import pomolaChinese from '../../POMOLA-CN.md?raw'
import { logger } from '@/lib/logger'

/** The languages the agreement is available in. Adding one is adding an entry to the table below. */
export type AgreementLanguage = 'en' | 'zh-CN'

type AgreementEdition = {
  /** The language's own name, which is how it is offered in the language switch. */
  label: string
  markdown: string
  /** Finds the version in this edition's text. */
  versionPattern: RegExp
}

const EDITIONS: Readonly<Record<AgreementLanguage, AgreementEdition>> = {
  en: { label: 'English', markdown: pomolaEnglish, versionPattern: /^Version:\s*(\S+)\s*$/m },
  'zh-CN': { label: '中文', markdown: pomolaChinese, versionPattern: /^版本：\s*(\S+)\s*$/m }
}

/** The order the languages are offered in. English is the reference edition. */
export const AGREEMENT_LANGUAGES: readonly AgreementLanguage[] = ['en', 'zh-CN']
const REFERENCE_LANGUAGE: AgreementLanguage = 'en'

function readVersion(language: AgreementLanguage): string | null {
  const edition: AgreementEdition = EDITIONS[language]
  return edition.versionPattern.exec(edition.markdown)?.[1] ?? null
}

/**
 * The version of the agreement bundled with this build. The agreement ships inside the app, so it
 * changes only when the app does. A user who accepted another version is asked again.
 */
export const AGREEMENT_VERSION: string = ((): string => {
  const version: string | null = readVersion(REFERENCE_LANGUAGE)
  // Without a version there is nothing to compare an acceptance with, so refuse to run.
  if (version === null) throw new Error(`The ${REFERENCE_LANGUAGE} agreement has no version line`)
  for (const language of AGREEMENT_LANGUAGES) {
    if (readVersion(language) !== version) {
      logger.warn('agreement.version_mismatch', { language, reference: version })
    }
  }
  return version
})()

export function agreementLabel(language: AgreementLanguage): string {
  return EDITIONS[language].label
}

export function agreementMarkdown(language: AgreementLanguage): string {
  return EDITIONS[language].markdown
}

/** Whether the edition is in the language the app is shown in, for example `zh-HK` and `zh-CN`. */
export function isInAppLanguage(language: AgreementLanguage, appLanguage: string): boolean {
  const family: string = language.split('-')[0].toLowerCase()
  return appLanguage.toLowerCase().startsWith(family)
}

/**
 * The edition a user starts with: the one in the app's language when there is one, otherwise
 * English. The user can switch to any other edition.
 */
export function defaultAgreementLanguage(appLanguage: string): AgreementLanguage {
  return (
    AGREEMENT_LANGUAGES.find((language: AgreementLanguage): boolean =>
      isInAppLanguage(language, appLanguage)
    ) ?? REFERENCE_LANGUAGE
  )
}
