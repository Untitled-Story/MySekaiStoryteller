import type { ThirdPartyLicenses } from '@/types/thirdPartyLicenses'

/** Loads the generated license list on demand; it is large and only the About page needs it. */
export async function loadThirdPartyLicenses(): Promise<ThirdPartyLicenses> {
  // The JSON import widens `source` to `string`; the generator script guarantees the real shape.
  const licenses: { default: unknown } = await import('@/assets/third-party-licenses.json')
  return licenses.default as ThirdPartyLicenses
}
