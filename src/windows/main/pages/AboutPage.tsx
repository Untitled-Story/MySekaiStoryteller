import type { JSX } from 'react'
import { useState } from 'react'
import { Scale, Sparkles } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import logo from '@/assets/logo.png'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { isMobileRuntime } from '@/lib/platform'
import { cn } from '@/lib/style'
import { OpenSourceLicensesDialog } from '../components/OpenSourceLicensesDialog'

type ProjectLink = {
  name: string
  url: string
}

type Acknowledgement = ProjectLink & {
  /** Locale key of a note that explains how the project is used. */
  noteKey?: 'about.acknowledgementsSekaiBest'
}

const ACKNOWLEDGEMENTS: readonly Acknowledgement[] = [
  { name: 'Sekai-World/sekai-viewer', url: 'https://github.com/Sekai-World/sekai-viewer' },
  {
    name: 'sekai.best',
    url: 'https://sekai.best',
    noteKey: 'about.acknowledgementsSekaiBest'
  },
  {
    name: 'lezzthanthree/SEKAI-Stories',
    url: 'https://github.com/lezzthanthree/SEKAI-Stories'
  }
]

const BUILT_WITH: readonly ProjectLink[] = [
  { name: 'Tauri', url: 'https://tauri.app' },
  { name: 'React', url: 'https://react.dev' },
  { name: 'PixiJS', url: 'https://pixijs.com' },
  {
    name: 'untitled-pixi-live2d-engine',
    url: 'https://github.com/Untitled-Story/untitled-pixi-live2d-engine'
  },
  { name: 'Live2D Cubism SDK', url: 'https://www.live2d.com/en/sdk/' }
]

function ExternalLinkText({ name, url }: ProjectLink): JSX.Element {
  return (
    <a
      href={url}
      onClick={(event: React.MouseEvent<HTMLAnchorElement>): void => {
        event.preventDefault()
        void openUrl(url)
      }}
      className="font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-4 transition-colors outline-none hover:decoration-foreground focus-visible:decoration-foreground motion-reduce:transition-none"
    >
      {name}
    </a>
  )
}

export default function AboutPage(): JSX.Element {
  const { t } = useTranslation()
  const mobileRuntime: boolean = isMobileRuntime()
  const [licensesOpen, setLicensesOpen] = useState<boolean>(false)
  return (
    <div
      className={cn(
        'relative h-full overflow-y-auto overscroll-none bg-background select-none scrollbar-thin scrollbar-thumb-muted-foreground/30 scrollbar-track-transparent',
        mobileRuntime && 'mobile-page-scrollbar'
      )}
    >
      <div className="relative mx-auto flex min-h-full w-full max-w-5xl flex-col px-6 py-10 pb-12 sm:px-10 sm:py-12">
        <section className="flex flex-col items-center text-center animate-in fade-in slide-in-from-bottom-2 duration-500">
          <div className="relative mb-5">
            <div className="absolute inset-2 rounded-[28%] bg-cyan-400/20 blur-2xl" />
            <div className="relative flex size-24 items-center justify-center rounded-[28%] border border-white/60 bg-white/75 shadow-[0_18px_50px_-22px_rgba(8,145,178,0.75)] backdrop-blur-xl dark:border-white/10 dark:bg-white/7">
              <img
                src={logo}
                draggable={false}
                alt={t('common.appLogo')}
                className="size-20 object-contain drop-shadow-sm"
              />
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-full border bg-background/70 px-3 py-1 text-[11px] font-medium tracking-[0.16em] text-muted-foreground shadow-sm backdrop-blur-md">
            <Sparkles className="size-3 text-cyan-500" />
            BUILD {__APP_VERSION__}
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-[-0.035em]">{t('about.appName')}</h1>
          <p className="mt-2 text-xs tracking-[0.18em] text-muted-foreground">
            {t('about.byline')}
          </p>
          <p className="mt-8 max-w-md text-sm leading-7 text-muted-foreground">
            {t('about.dedication')}
          </p>
        </section>

        <section className="mx-auto mt-12 flex w-full max-w-md flex-col items-center gap-6 text-center animate-in fade-in slide-in-from-bottom-2 duration-500 delay-100 fill-mode-both motion-reduce:animate-none">
          <div className="w-full">
            <h2 className="text-xs font-medium tracking-[0.18em] text-muted-foreground uppercase">
              {t('about.acknowledgements')}
            </h2>
            <ul className="mt-4 space-y-3 text-sm leading-6">
              {ACKNOWLEDGEMENTS.map(
                (item: Acknowledgement): JSX.Element => (
                  <li key={item.url}>
                    <ExternalLinkText name={item.name} url={item.url} />
                    {item.noteKey ? (
                      <p className="text-xs leading-5 text-muted-foreground">{t(item.noteKey)}</p>
                    ) : null}
                  </li>
                )
              )}
            </ul>
          </div>

          <div className="w-full">
            <h2 className="text-xs font-medium tracking-[0.18em] text-muted-foreground uppercase">
              {t('about.acknowledgementsBuiltWith')}
            </h2>
            <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm leading-6">
              {BUILT_WITH.map(
                (item: ProjectLink): JSX.Element => (
                  <li key={item.url}>
                    <ExternalLinkText name={item.name} url={item.url} />
                  </li>
                )
              )}
            </ul>
          </div>

          <p className="text-xs leading-5 text-muted-foreground">
            {t('about.acknowledgementsEveryone')}
          </p>

          <Button
            variant="outline"
            size="sm"
            onClick={(): void => setLicensesOpen(true)}
            className="mt-2"
          >
            <Scale />
            {t('about.openSourceLicenses')}
          </Button>
        </section>
      </div>
      <OpenSourceLicensesDialog open={licensesOpen} onOpenChange={setLicensesOpen} />
    </div>
  )
}
