const RELEASES_URL: string =
  'https://api.github.com/repos/Untitled-Story/MySekaiStoryteller/releases?per_page=30'
const REQUEST_TIMEOUT_MS: number = 10_000

export const UPDATE_CHECK_INTERVAL_MS: number = 24 * 60 * 60 * 1000

export type AvailableUpdate = {
  tag: string
  version: string
  url: string
  prerelease: boolean
}

type GithubRelease = {
  tag_name: string
  html_url: string
  draft: boolean
  prerelease: boolean
}

type ParsedVersion = {
  core: [number, number, number]
  prerelease: string[]
}

// The official SemVer 2.0.0 expression with an optional leading `v`.
const VERSION_PATTERN: RegExp =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

function parseVersion(raw: string): ParsedVersion | null {
  const match: RegExpExecArray | null = VERSION_PATTERN.exec(raw.trim())
  if (!match) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : []
  }
}

function comparePrereleaseIdentifier(left: string, right: string): number {
  const leftNumeric: boolean = /^\d+$/.test(left)
  const rightNumeric: boolean = /^\d+$/.test(right)
  if (leftNumeric && rightNumeric) return Number(left) - Number(right)
  if (leftNumeric) return -1
  if (rightNumeric) return 1
  return left < right ? -1 : left > right ? 1 : 0
}

/** Semver 2.0.0 precedence; build metadata is ignored. */
function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let index: number = 0; index < 3; index += 1) {
    const difference: number = left.core[index] - right.core[index]
    if (difference !== 0) return difference
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    return right.prerelease.length - left.prerelease.length
  }
  const shared: number = Math.min(left.prerelease.length, right.prerelease.length)
  for (let index: number = 0; index < shared; index += 1) {
    const difference: number = comparePrereleaseIdentifier(
      left.prerelease[index],
      right.prerelease[index]
    )
    if (difference !== 0) return difference
  }
  return left.prerelease.length - right.prerelease.length
}

/**
 * Finds the newest published release that is newer than `currentVersion`.
 * Prereleases are only considered when the running build is itself a prerelease.
 */
export async function fetchAvailableUpdate(
  currentVersion: string
): Promise<AvailableUpdate | null> {
  const current: ParsedVersion | null = parseVersion(currentVersion)
  if (!current) return null
  const includePrerelease: boolean = current.prerelease.length > 0

  const controller: AbortController = new AbortController()
  const timeout: number = window.setTimeout((): void => controller.abort(), REQUEST_TIMEOUT_MS)
  let releases: GithubRelease[]
  try {
    const response: Response = await fetch(RELEASES_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal
    })
    if (!response.ok) {
      throw new Error(`GitHub releases request failed with status ${response.status}`)
    }
    releases = (await response.json()) as GithubRelease[]
  } finally {
    window.clearTimeout(timeout)
  }

  let newest: { release: GithubRelease; version: ParsedVersion } | null = null
  for (const release of releases) {
    if (release.draft) continue
    const version: ParsedVersion | null = parseVersion(release.tag_name)
    if (!version || compareVersions(version, current) <= 0) continue
    // A release can be mislabelled, so the parsed tag is checked as well as the GitHub flag.
    if (!includePrerelease && (release.prerelease || version.prerelease.length > 0)) continue
    if (!newest || compareVersions(version, newest.version) > 0) {
      newest = { release, version }
    }
  }
  if (!newest) return null

  return {
    tag: newest.release.tag_name,
    version: newest.release.tag_name.replace(/^v/, ''),
    url: newest.release.html_url,
    prerelease: newest.release.prerelease
  }
}
