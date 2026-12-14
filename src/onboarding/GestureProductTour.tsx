import type { JSX } from 'react'
import { useMemo } from 'react'
import type { DriveStep } from 'driver.js'
import { ProductTour } from './ProductTour'
import { useTranslation } from 'react-i18next'

/**
 * Introduces the touch gestures of the story tree. Each one stands for a mouse action on the
 * desktop, and the same gestures work in the other lists of the app.
 */
export function GestureProductTour({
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
        element: '[data-tour="editor-story-tree"]',
        popover: {
          title: t('onboarding.gestureIntroTitle'),
          description: t('onboarding.gestureIntroDescription'),
          side: 'bottom',
          align: 'center'
        }
      },
      {
        element: '[data-tour="editor-story-first-row"]',
        popover: {
          title: t('onboarding.gestureTapTitle'),
          description: t('onboarding.gestureTapDescription'),
          side: 'bottom',
          align: 'center'
        }
      },
      {
        element: '[data-tour="editor-story-first-row"]',
        popover: {
          title: t('onboarding.gestureDoubleTapTitle'),
          description: t('onboarding.gestureDoubleTapDescription'),
          side: 'bottom',
          align: 'center'
        }
      },
      {
        element: '[data-tour="editor-story-first-row"]',
        popover: {
          title: t('onboarding.gestureLongPressTitle'),
          description: t('onboarding.gestureLongPressDescription'),
          side: 'bottom',
          align: 'center'
        }
      },
      {
        element: '[data-tour="editor-story-first-row"]',
        popover: {
          title: t('onboarding.gestureDragTitle'),
          description: t('onboarding.gestureDragDescription'),
          side: 'bottom',
          align: 'center'
        }
      },
      {
        element: '[data-tour="editor-story-first-row"]',
        popover: {
          title: t('onboarding.gestureSwipeTitle'),
          description: t('onboarding.gestureSwipeDescription'),
          side: 'bottom',
          align: 'center'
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
      startDelayMs={700}
      onlyVisibleSteps
    />
  )
}
