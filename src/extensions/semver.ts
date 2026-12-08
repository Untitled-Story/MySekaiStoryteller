export type ParsedSemver = {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly string[]
}

export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed: string = raw.trim().replace(/^v/, '')
  const withoutBuild: string = trimmed.split('+')[0] ?? ''
  const dashIdx: number = withoutBuild.indexOf('-')
  const corePart: string = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild
  const prePart: string = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : ''
  const segments: string[] = corePart.split('.')
  if (segments.length !== 3) return null
  const major: number = Number(segments[0])
  const minor: number = Number(segments[1])
  const patch: number = Number(segments[2])
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) {
    return null
  }
  if (major < 0 || minor < 0 || patch < 0) return null
  const prerelease: readonly string[] = prePart ? prePart.split('.').filter(Boolean) : []
  return { major, minor, patch, prerelease }
}

export function compareSemver(left: ParsedSemver, right: ParsedSemver): number {
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  if (left.patch !== right.patch) return left.patch - right.patch
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1
  const len: number = Math.max(left.prerelease.length, right.prerelease.length)
  for (let i = 0; i < len; i += 1) {
    const a: string | undefined = left.prerelease[i]
    const b: string | undefined = right.prerelease[i]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    const aNum: boolean = /^\d+$/.test(a)
    const bNum: boolean = /^\d+$/.test(b)
    if (aNum && bNum) return Number(a) - Number(b)
    if (aNum) return -1
    if (bNum) return 1
    return a < b ? -1 : 1
  }
  return 0
}

export function satisfiesSemverRange(version: string, range: string): boolean {
  const parsed: ParsedSemver | null = parseSemver(version)
  if (!parsed) return false
  const normalizedRange: string = range.trim()
  if (!normalizedRange || normalizedRange === '*') {
    return parsed.prerelease.length === 0
  }

  const branches: string[] = normalizedRange.split('||').map((part: string): string => part.trim())
  return branches.some((branch: string): boolean => {
    if (!branch) return false
    const comparators: string[] = branch.split(/\s+/).filter(Boolean)
    if (!comparators.every((comparator: string): boolean => matchComparator(parsed, comparator))) {
      return false
    }
    if (parsed.prerelease.length === 0) return true
    return comparators.some((comparator: string): boolean =>
      comparatorAllowsPrerelease(parsed, comparator)
    )
  })
}

type PartialVersion = {
  major: number
  minor: number | null
  patch: number | null
  prerelease: readonly string[]
}

function parsePartialVersion(raw: string): PartialVersion | null {
  const withoutBuild: string = raw.trim().replace(/^v/, '').split('+')[0] ?? ''
  const dashIdx: number = withoutBuild.indexOf('-')
  const corePart: string = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild
  const prePart: string = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : ''
  const parts: string[] = corePart.split('.')
  if (parts.length < 1 || parts.length > 3) return null
  const major: number = Number(parts[0])
  if (!Number.isInteger(major) || major < 0) return null
  const minor: number | null =
    parts[1] !== undefined && parts[1] !== 'x' && parts[1] !== '*' ? Number(parts[1]) : null
  const patch: number | null =
    parts[2] !== undefined && parts[2] !== 'x' && parts[2] !== '*' ? Number(parts[2]) : null
  if (minor !== null && (!Number.isInteger(minor) || minor < 0)) return null
  if (patch !== null && (!Number.isInteger(patch) || patch < 0)) return null
  const prerelease: readonly string[] = prePart ? prePart.split('.').filter(Boolean) : []
  return { major, minor, patch, prerelease }
}

function extractComparatorPartial(comparator: string): PartialVersion | null {
  if (comparator === '*' || comparator === 'x') return null
  if (comparator.startsWith('^') || comparator.startsWith('~')) {
    return parsePartialVersion(comparator.slice(1))
  }
  const opMatch: RegExpMatchArray | null = comparator.match(/^(>=|<=|>|<|=)?(.+)$/)
  if (!opMatch) return null
  return parsePartialVersion(opMatch[2])
}

function comparatorAllowsPrerelease(version: ParsedSemver, comparator: string): boolean {
  const partial: PartialVersion | null = extractComparatorPartial(comparator)
  if (!partial || partial.prerelease.length === 0) return false
  return (
    partial.major === version.major &&
    (partial.minor ?? 0) === version.minor &&
    (partial.patch ?? 0) === version.patch
  )
}

function matchComparator(version: ParsedSemver, comparator: string): boolean {
  if (comparator === '*' || comparator === 'x') return true

  if (comparator.startsWith('^')) {
    const partial = parsePartialVersion(comparator.slice(1))
    if (!partial) return false
    const lower: ParsedSemver = {
      major: partial.major,
      minor: partial.minor ?? 0,
      patch: partial.patch ?? 0,
      prerelease: partial.prerelease
    }
    const upper: ParsedSemver =
      partial.major > 0
        ? { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
        : partial.minor !== null && partial.minor > 0
          ? { major: 0, minor: partial.minor + 1, patch: 0, prerelease: [] }
          : partial.minor !== null
            ? { major: 0, minor: 0, patch: (partial.patch ?? 0) + 1, prerelease: [] }
            : { major: 1, minor: 0, patch: 0, prerelease: [] }
    return compareSemver(version, lower) >= 0 && compareSemver(version, upper) < 0
  }

  if (comparator.startsWith('~')) {
    const partial = parsePartialVersion(comparator.slice(1))
    if (!partial) return false
    const lower: ParsedSemver = {
      major: partial.major,
      minor: partial.minor ?? 0,
      patch: partial.patch ?? 0,
      prerelease: partial.prerelease
    }
    const upper: ParsedSemver =
      partial.minor !== null
        ? { major: partial.major, minor: partial.minor + 1, patch: 0, prerelease: [] }
        : { major: partial.major + 1, minor: 0, patch: 0, prerelease: [] }
    return compareSemver(version, lower) >= 0 && compareSemver(version, upper) < 0
  }

  const opMatch: RegExpMatchArray | null = comparator.match(/^(>=|<=|>|<|=)?(.+)$/)
  if (!opMatch) return false
  const op: string = opMatch[1] ?? '='
  const partial = parsePartialVersion(opMatch[2])
  if (!partial) return false
  const target: ParsedSemver = {
    major: partial.major,
    minor: partial.minor ?? 0,
    patch: partial.patch ?? 0,
    prerelease: partial.prerelease
  }

  if (op === '=') {
    if (partial.minor === null) return version.major === partial.major
    if (partial.patch === null) {
      return version.major === partial.major && version.minor === partial.minor
    }
    return compareSemver(version, target) === 0
  }
  const cmp: number = compareSemver(version, target)
  if (op === '>=') return cmp >= 0
  if (op === '<=') return cmp <= 0
  if (op === '>') return cmp > 0
  if (op === '<') return cmp < 0
  return false
}
