/** The product tours. Each one has a version, kept in {@link TOUR_VERSIONS}. */
export type TourId = 'main' | 'editor' | 'explore' | 'gesture'

/**
 * The current version of each tour. A tour is shown to someone who has not completed it, or who
 * completed an older version. Raise a version when a tour changes enough that everyone should see
 * it again, and leave it alone for small fixes.
 */
export const TOUR_VERSIONS: Readonly<Record<TourId, number>> = {
  main: 1,
  editor: 1,
  explore: 1,
  gesture: 1
}

export type OnboardingSettings = {
  /** The version of each tour that was completed, by tour id. Absent means never completed. */
  completedTours: Readonly<Record<string, number>>
}

export const DEFAULT_ONBOARDING: OnboardingSettings = {
  completedTours: {}
}

/** Keeps every valid entry, including tours that only a newer version of the app knows. */
export function normalizeOnboardingSettings(
  value: Partial<OnboardingSettings> | undefined
): OnboardingSettings {
  const completedTours: Record<string, number> = {}
  for (const [tour, version] of Object.entries(value?.completedTours ?? {})) {
    if (Number.isInteger(version) && version > 0) completedTours[tour] = version
  }
  return { completedTours }
}

export function isTourDue(onboarding: OnboardingSettings, tour: TourId): boolean {
  return (onboarding.completedTours[tour] ?? 0) < TOUR_VERSIONS[tour]
}

export function markTourCompleted(
  onboarding: OnboardingSettings,
  tour: TourId
): OnboardingSettings {
  const stored: number = onboarding.completedTours[tour] ?? 0
  return {
    completedTours: { ...onboarding.completedTours, [tour]: Math.max(stored, TOUR_VERSIONS[tour]) }
  }
}

export function onboardingSettingsEqual(
  left: OnboardingSettings,
  right: OnboardingSettings
): boolean {
  const leftTours: [string, number][] = Object.entries(left.completedTours)
  return (
    leftTours.length === Object.keys(right.completedTours).length &&
    leftTours.every(
      ([tour, version]: [string, number]): boolean => right.completedTours[tour] === version
    )
  )
}
