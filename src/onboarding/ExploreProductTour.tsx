import type { JSX } from 'react'
import { useMemo } from 'react'
import type { DriveStep } from 'driver.js'
import { ProductTour } from './ProductTour'
import { useTranslation } from 'react-i18next'

/**
 * A short look at the models, downloads and extensions in the main window. The steps whose
 * element is not on screen are dropped: the desktop sidebar has an entry for each feature, while
 * the phone and tablet layouts have a button that leads to them instead.
 */
export function ExploreProductTour({
  active,
  onComplete
}: {
  active: boolean
  onComplete: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const steps: readonly DriveStep[] = useMemo(
    (): readonly DriveStep[] => [
      {
        popover: {
          title: t('onboarding.exploreTitle'),
          description: t('onboarding.exploreDescription')
        }
      },
      {
        element: '[data-tour="main-models"]',
        popover: {
          title: t('onboarding.exploreModelsTitle'),
          description: t('onboarding.exploreModelsDescription'),
          side: 'right',
          align: 'center'
        }
      },
      {
        element: '[data-tour="main-model-download"]',
        popover: {
          title: t('onboarding.exploreDownloadTitle'),
          description: t('onboarding.exploreDownloadDescription'),
          side: 'right',
          align: 'center'
        }
      },
      {
        element: '[data-tour="main-extensions"]',
        popover: {
          title: t('onboarding.exploreExtensionsTitle'),
          description: t('onboarding.exploreExtensionsDescription'),
          side: 'right',
          align: 'center'
        }
      },
      {
        element: '[data-tour="main-more"]',
        popover: {
          title: t('onboarding.exploreMoreTitle'),
          description: t('onboarding.exploreMoreDescription'),
          side: 'top',
          align: 'end'
        }
      }
    ],
    [t]
  )

  return (
    <ProductTour
      active={active}
      steps={steps}
      onComplete={onComplete}
      startDelayMs={800}
      onlyVisibleSteps
    />
  )
}
