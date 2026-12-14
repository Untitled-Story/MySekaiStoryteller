type Vowel = 'a' | 'i' | 'u' | 'e' | 'o'

export type MouthPose = {
  /** Value for `ParamMouthOpenY`, 0 to 1. */
  open: number
  /** Value for `ParamMouthForm`, -1 (rounded) to 1 (spread). */
  form: number
}

type MouthKeyframe = MouthPose & {
  timeMs: number
}

export type MouthTrack = {
  /** How long the mouth moves, which is how long the line takes to say. */
  durationMs: number
  keyframes: readonly MouthKeyframe[]
}

/** Reads a run of Han characters and returns one numbered-tone pinyin syllable per character (`ni3`, `ma0`). */
export type HanReader = (run: string) => readonly string[]

type Unit = {
  /** The vowel shape the mouth opens to; none for a held closure (`っ`, `ん`) and for pauses. */
  vowel: Vowel | null
  /** The vowel of a mora split off this one: the other half of a Chinese diphthong. Without one the split
   * mora repeats `vowel`. */
  echo?: Vowel
  /** The syllable starts with the lips together (m, b, p). */
  lipsClosed: boolean
  /** The syllable ends with the mouth closing on a nasal. */
  nasalTail: boolean
  weight: number
  energy: number
  /** す and し at the end of a phrase are spoken without voice, so the mouth barely moves. */
  devoiceable?: boolean
  /** The punctuation a pause stands for, empty for a space; only set on pauses. */
  pause?: string
}

// The openings make the mouth about as open as the one a voice moves: 0.20 on average and 0.42 at most for
// the recorded story they were measured against.
const VOWEL_POSE: Readonly<Record<Vowel, MouthPose>> = {
  a: { open: 0.4, form: 0 },
  i: { open: 0.22, form: 0.5 },
  u: { open: 0.19, form: -0.4 },
  e: { open: 0.28, form: 0.3 },
  o: { open: 0.3, form: -0.3 }
}
const VOWEL_ORDER: readonly Vowel[] = ['a', 'i', 'u', 'e', 'o']
// How open a vowel is, used to pick the nucleus of a pinyin triphthong.
const VOWEL_OPENNESS: Readonly<Record<Vowel, number>> = { a: 3, e: 2, o: 2, i: 1, u: 1 }

// The mouth never shuts completely between two syllables, it only narrows.
const VALLEY_RATIO: number = 0.5
const NASAL_TAIL_OPEN: number = 0.08
const PHRASE_DECLINATION: number = 0.15
const EXCLAMATION_BOOST: number = 1.2
const JITTER: number = 0.05
// A weight of 1 is one Japanese mora, spoken at a natural pace unless the caller gives less time than that.
// The recorded voices of a Chinese story were spoken at 230 ms per unit of weight on average. 190 is
// deliberately quicker than that.
const UNIT_MS: number = 190
// A mora split off another one that repeats its vowel is spoken more softly.
const ECHO_ENERGY: number = 0.6

const KANA_ROWS: ReadonlyArray<readonly [string, boolean]> = [
  ['あいうえお', false],
  ['かきくけこ', false],
  ['がぎぐげご', false],
  ['さしすせそ', false],
  ['ざじずぜぞ', false],
  ['たちつてと', false],
  ['だぢづでど', false],
  ['なにぬねの', false],
  ['はひふへほ', false],
  ['ばびぶべぼ', true],
  ['ぱぴぷぺぽ', true],
  ['まみむめも', true],
  ['らりるれろ', false]
]
const KANA_VOWEL: ReadonlyMap<string, { vowel: Vowel; lipsClosed: boolean }> = buildKanaTable()
const SMALL_KANA_VOWEL: Readonly<Record<string, Vowel>> = {
  ぁ: 'a',
  ぃ: 'i',
  ぅ: 'u',
  ぇ: 'e',
  ぉ: 'o',
  ゃ: 'a',
  ゅ: 'u',
  ょ: 'o',
  ゎ: 'a'
}
const DEVOICED_KANA: ReadonlySet<string> = new Set<string>(['す', 'し'])

const PINYIN_INITIALS: readonly string[] = [
  'zh',
  'ch',
  'sh',
  'b',
  'p',
  'm',
  'f',
  'd',
  't',
  'n',
  'l',
  'g',
  'k',
  'h',
  'j',
  'q',
  'x',
  'r',
  'z',
  'c',
  's',
  'y',
  'w'
]
const TONE_WEIGHT: Readonly<Record<string, number>> = { '1': 1, '2': 1, '3': 1.25, '4': 0.9 }
const NEUTRAL_TONE_WEIGHT: number = 0.6
// Digits are read the way they are in Chinese, which also gives Japanese numbers a plausible mouth.
const DIGIT_PINYIN: readonly string[] = [
  'ling2',
  'yi1',
  'er4',
  'san1',
  'si4',
  'wu3',
  'liu4',
  'qi1',
  'ba1',
  'jiu3'
]

const PAUSE_WEIGHT: Readonly<Record<string, number>> = {
  '、': 0.8,
  '，': 0.8,
  ',': 0.8,
  ';': 0.8,
  '；': 0.8,
  ':': 0.8,
  '：': 0.8,
  '。': 1.5,
  '！': 1.5,
  '？': 1.5,
  '.': 1.5,
  '!': 1.5,
  '?': 1.5,
  '…': 1.5,
  '\n': 1.5
}
const SPACE_PAUSE_WEIGHT: number = 0.25

function buildKanaTable(): ReadonlyMap<string, { vowel: Vowel; lipsClosed: boolean }> {
  const table: Map<string, { vowel: Vowel; lipsClosed: boolean }> = new Map()
  for (const [row, lipsClosed] of KANA_ROWS) {
    ;[...row].forEach((kana: string, index: number): void => {
      table.set(kana, { vowel: VOWEL_ORDER[index], lipsClosed })
    })
  }
  ;[...'やゆよ'].forEach((kana: string, index: number): void => {
    table.set(kana, { vowel: (['a', 'u', 'o'] as const)[index], lipsClosed: false })
  })
  table.set('わ', { vowel: 'a', lipsClosed: false })
  table.set('を', { vowel: 'o', lipsClosed: false })
  return table
}

function toHiragana(char: string): string {
  const code: number = char.charCodeAt(0)
  return code >= 0x30a1 && code <= 0x30f6 ? String.fromCharCode(code - 0x60) : char
}

function hashVowel(char: string): Vowel {
  return VOWEL_ORDER[(char.codePointAt(0) ?? 0) % VOWEL_ORDER.length]
}

function createUnit(vowel: Vowel | null, overrides: Partial<Unit> = {}): Unit {
  return { vowel, lipsClosed: false, nasalTail: false, weight: 1, energy: 1, ...overrides }
}

/** A fixed pseudo-random value in [0, 1) per seed, so the same text always moves the same way. */
function pseudoRandom(seed: number): number {
  const noise: number = Math.sin((seed + 1) * 12.9898) * 43758.5453
  return noise - Math.floor(noise)
}

/** Splits a pinyin final into at most two vowel shapes, keeping the glide and the most open vowel. */
function pinyinVowels(final: string): { vowels: Vowel[]; nasalTail: boolean } {
  const normalized: string = final.replace(/[üv]/g, 'u')
  const nasalTail: boolean = /ng?$/.test(normalized)
  const vowels: Vowel[] = []
  for (const letter of normalized.replace(/ng?$/, '')) {
    const vowel: Vowel | undefined = VOWEL_ORDER.find((v: Vowel): boolean => v === letter)
    if (vowel && vowels[vowels.length - 1] !== vowel) vowels.push(vowel)
  }
  if (vowels.length > 2) {
    const nucleus: Vowel = vowels
      .slice(1)
      .reduce(
        (best: Vowel, v: Vowel): Vowel => (VOWEL_OPENNESS[v] > VOWEL_OPENNESS[best] ? v : best)
      )
    return { vowels: [vowels[0], nucleus], nasalTail }
  }
  return { vowels, nasalTail }
}

function pinyinToUnit(syllable: string): Unit | null {
  const match: RegExpMatchArray | null = syllable.toLowerCase().match(/^([a-züv]+)([0-5])?$/)
  if (!match) return null
  const body: string = match[1]
  const tone: string | undefined = match[2]
  const initial: string = PINYIN_INITIALS.find((i: string): boolean => body.startsWith(i)) ?? ''
  let final: string = body.slice(initial.length)
  // y and w stand for the glides i and u, which the written final may already contain.
  if (initial === 'y' && !/^[iuüv]/.test(final)) final = `i${final}`
  if (initial === 'w' && !/^u/.test(final)) final = `u${final}`
  const { vowels, nasalTail }: { vowels: Vowel[]; nasalTail: boolean } = pinyinVowels(final)
  if (vowels.length === 0) return null
  // One mora has room for one vowel: the most open one, with the other left for a mora split off it.
  const nucleus: Vowel = vowels.reduce(
    (best: Vowel, v: Vowel): Vowel => (VOWEL_OPENNESS[v] > VOWEL_OPENNESS[best] ? v : best)
  )
  const neutral: boolean = tone === undefined || tone === '0' || tone === '5'
  return createUnit(nucleus, {
    echo: vowels.find((v: Vowel): boolean => v !== nucleus),
    lipsClosed: ['b', 'p', 'm'].includes(initial),
    nasalTail,
    weight: neutral ? NEUTRAL_TONE_WEIGHT : TONE_WEIGHT[tone],
    energy: neutral ? 0.7 : 1
  })
}

function latinUnits(word: string): Unit[] {
  const units: Unit[] = []
  // Only the vowel groups count; a trailing run of consonants would make the match quadratic.
  for (const group of word.toLowerCase().match(/[aeiouy]+/g) ?? []) {
    const letter: string = group[0] === 'y' ? 'i' : group[0]
    const vowel: Vowel | undefined = VOWEL_ORDER.find((v: Vowel): boolean => v === letter)
    if (vowel) units.push(createUnit(vowel))
  }
  return units.length > 0 ? units : [createUnit(hashVowel(word))]
}

/** Turns text into the syllables the mouth is shaped by, treating Chinese as if it were Japanese moras. */
function textToUnits(text: string, readHan: HanReader | undefined): Unit[] {
  const units: Unit[] = []
  const chars: string[] = [...text]
  let index: number = 0
  while (index < chars.length) {
    const char: string = chars[index]
    const kana: string = toHiragana(char)
    const previous: Unit | undefined = units[units.length - 1]
    const pauseWeight: number | undefined = PAUSE_WEIGHT[char]

    if (pauseWeight !== undefined || /\s/.test(char)) {
      units.push(
        createUnit(null, {
          weight: pauseWeight ?? SPACE_PAUSE_WEIGHT,
          pause: pauseWeight === undefined ? '' : char
        })
      )
      index += 1
    } else if (KANA_VOWEL.has(kana)) {
      const { vowel, lipsClosed }: { vowel: Vowel; lipsClosed: boolean } = KANA_VOWEL.get(kana)!
      units.push(createUnit(vowel, { lipsClosed, devoiceable: DEVOICED_KANA.has(kana) }))
      index += 1
    } else if (kana in SMALL_KANA_VOWEL) {
      // きゃ, ふぁ: the small kana changes the vowel of the mora before it instead of adding one.
      if (previous && previous.vowel !== null) {
        previous.vowel = SMALL_KANA_VOWEL[kana]
      } else {
        units.push(createUnit(SMALL_KANA_VOWEL[kana]))
      }
      index += 1
    } else if (kana === 'っ') {
      units.push(createUnit(null, { lipsClosed: true, weight: 0.8 }))
      index += 1
    } else if (kana === 'ん') {
      units.push(createUnit(null, { nasalTail: true }))
      index += 1
    } else if (kana === 'ー') {
      if (previous && previous.pause === undefined) previous.weight += 1
      index += 1
    } else if (/[A-Za-z]/.test(char)) {
      let end: number = index
      while (end < chars.length && /[A-Za-z]/.test(chars[end])) end += 1
      units.push(...latinUnits(chars.slice(index, end).join('')))
      index = end
    } else if (/\p{Script=Han}/u.test(char)) {
      let end: number = index
      while (end < chars.length && /\p{Script=Han}/u.test(chars[end])) end += 1
      const run: string = chars.slice(index, end).join('')
      const syllables: readonly string[] = readHan ? readHan(run) : []
      chars.slice(index, end).forEach((han: string, offset: number): void => {
        units.push(
          (syllables[offset] ? pinyinToUnit(syllables[offset]) : null) ?? createUnit(hashVowel(han))
        )
      })
      index = end
    } else if (/[0-9]/.test(char)) {
      units.push(pinyinToUnit(DIGIT_PINYIN[Number(char)]) ?? createUnit(hashVowel(char)))
      index += 1
    } else if (/[\p{L}\p{N}]/u.test(char)) {
      units.push(createUnit(hashVowel(char)))
      index += 1
    } else {
      index += 1
    }
  }
  return units
}

function hashText(text: string): number {
  let hash: number = 0
  for (const char of text) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 100003
  return hash
}

/**
 * Speakers do not give a line the number of moras the text adds up to. The line gets plus or minus a random
 * amount of up to `spread` (less for short lines): the missing ones are dropped from random places, the
 * extra ones split off random moras as an echo. The count is of moras and not of characters, so that a
 * Latin word of nine letters is not given nine.
 */
function spreadMoraCount(units: Unit[], text: string, spread: number): Unit[] {
  const speech: number[] = []
  units.forEach((unit: Unit, index: number): void => {
    if (unit.pause === undefined) speech.push(index)
  })
  const range: number = Math.min(spread, Math.floor(speech.length / 2))
  if (speech.length === 0 || range <= 0) return units

  const hash: number = hashText(text)
  const delta: number = Math.floor(pseudoRandom(hash) * (2 * range + 1)) - range
  const order: number[] = [...speech]
  for (let i: number = order.length - 1; i > 0; i -= 1) {
    const j: number = Math.floor(pseudoRandom(hash + i) * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  const dropped: Set<number> = new Set<number>()
  const extras: Map<number, number> = new Map<number, number>()
  if (delta < 0) {
    order.slice(0, Math.min(-delta, speech.length - 1)).forEach((i: number): void => {
      dropped.add(i)
    })
  } else {
    order.forEach((i: number, rank: number): void => {
      extras.set(i, Math.floor(delta / speech.length) + (rank < delta % speech.length ? 1 : 0))
    })
  }

  return units.flatMap((unit: Unit, index: number): Unit[] => {
    if (dropped.has(index)) return []
    const extra: number = unit.vowel ? (extras.get(index) ?? 0) : 0
    if (extra === 0) return [unit]
    const pieces: Unit[] = [{ ...unit, nasalTail: false }]
    for (let i: number = 0; i < extra; i += 1) {
      const vowel: Vowel = i === 0 && unit.echo ? unit.echo : unit.vowel!
      pieces.push(
        createUnit(vowel, {
          weight: unit.weight,
          energy: unit.energy * (vowel === unit.vowel ? ECHO_ENERGY : 1)
        })
      )
    }
    pieces[pieces.length - 1].nasalTail = unit.nasalTail
    return pieces
  })
}

/** Phrases fade out towards their end, and an exclamation is spoken louder. */
function shapePhraseEnergy(units: Unit[]): void {
  let start: number = 0
  units.forEach((unit: Unit, index: number): void => {
    const last: boolean = index === units.length - 1
    const boundary: boolean = unit.pause !== undefined && unit.pause !== ''
    if (!boundary && !last) return
    const end: number = boundary ? index : index + 1
    const boost: number = unit.pause === '！' || unit.pause === '!' ? EXCLAMATION_BOOST : 1
    const count: number = end - start
    for (let i: number = start; i < end; i += 1) {
      units[i].energy *=
        boost * (1 - PHRASE_DECLINATION * (count > 1 ? (i - start) / (count - 1) : 0))
    }
    start = index + 1
  })
}

function unitJitter(index: number): number {
  return 1 + JITTER * (2 * pseudoRandom(index) - 1)
}

function peak(vowel: Vowel, energy: number, jitter: number): MouthPose {
  const pose: MouthPose = VOWEL_POSE[vowel]
  return { open: Math.min(1, pose.open * energy * jitter), form: pose.form }
}

/**
 * Builds the mouth movement for a line of text without any audio. Every mora gets a time slice in
 * proportion to its weight, and the mouth swings from a narrowed valley up to the mora's vowel shape and
 * back; bilabials close the lips first and a nasal ending closes them last.
 */
export function buildMouthTrack(
  text: string,
  durationMs: number = Infinity,
  readHan?: HanReader,
  moraSpread: number = 0
): MouthTrack {
  const units: Unit[] = spreadMoraCount(textToUnits(text, readHan), text, moraSpread)
  units.forEach((unit: Unit, index: number): void => {
    const next: Unit | undefined = units[index + 1]
    if (unit.devoiceable && (!next || next.pause !== undefined)) unit.energy *= 0.5
  })
  shapePhraseEnergy(units)
  const totalWeight: number = units.reduce(
    (sum: number, unit: Unit): number => sum + unit.weight,
    0
  )
  const speakingMs: number = Math.min(durationMs, totalWeight * UNIT_MS)
  const closed: MouthPose = { open: 0, form: 0 }
  const keyframes: MouthKeyframe[] = [{ timeMs: 0, ...closed }]
  if (totalWeight <= 0 || speakingMs <= 0) return { durationMs: 0, keyframes }

  let cursor: number = 0
  units.forEach((unit: Unit, index: number): void => {
    const unitMs: number = (unit.weight / totalWeight) * speakingMs
    const start: number = cursor
    cursor += unitMs
    if (unit.pause !== undefined) {
      keyframes.push({ timeMs: start + unitMs * 0.3, ...closed })
      return
    }

    const jitter: number = unitJitter(index)
    const shape: MouthPose | null = unit.vowel ? peak(unit.vowel, unit.energy, jitter) : null
    if (unit.lipsClosed) {
      keyframes.push({ timeMs: start + unitMs * 0.1, open: 0, form: shape?.form ?? 0 })
    }
    if (shape) {
      keyframes.push({ timeMs: start + unitMs * (unit.lipsClosed ? 0.55 : 0.4), ...shape })
    }
    const tail: MouthPose = shape ?? closed
    keyframes.push({
      timeMs: start + unitMs,
      open: unit.nasalTail ? NASAL_TAIL_OPEN : tail.open * VALLEY_RATIO,
      form: tail.form * 0.5
    })
  })
  keyframes.push({ timeMs: speakingMs, ...closed })
  return { durationMs: speakingMs, keyframes }
}

/** Reads the mouth pose at a time. Pure, so playback, seeking and video export all see the same mouth. */
export function sampleMouthTrack(track: MouthTrack, timeMs: number): MouthPose {
  const keyframes: readonly MouthKeyframe[] = track.keyframes
  if (timeMs <= keyframes[0].timeMs) return { open: keyframes[0].open, form: keyframes[0].form }
  const lastFrame: MouthKeyframe = keyframes[keyframes.length - 1]
  if (timeMs >= lastFrame.timeMs) return { open: lastFrame.open, form: lastFrame.form }

  let low: number = 0
  let high: number = keyframes.length - 1
  while (high - low > 1) {
    const mid: number = (low + high) >> 1
    if (keyframes[mid].timeMs <= timeMs) low = mid
    else high = mid
  }
  const from: MouthKeyframe = keyframes[low]
  const to: MouthKeyframe = keyframes[high]
  const span: number = to.timeMs - from.timeMs
  const t: number = span > 0 ? (timeMs - from.timeMs) / span : 1
  return {
    open: Math.max(0, hermite(keyframes, low, high, t, span, 'open')),
    form: hermite(keyframes, low, high, t, span, 'form')
  }
}

/** Slope at a keyframe: flat at a peak or valley, and the same on both sides everywhere else. */
function tangent(keyframes: readonly MouthKeyframe[], index: number, key: keyof MouthPose): number {
  if (index <= 0 || index >= keyframes.length - 1) return 0
  const before: MouthKeyframe = keyframes[index - 1]
  const at: MouthKeyframe = keyframes[index]
  const after: MouthKeyframe = keyframes[index + 1]
  const spanBefore: number = at.timeMs - before.timeMs
  const spanAfter: number = after.timeMs - at.timeMs
  if (spanBefore <= 0 || spanAfter <= 0) return 0
  const slopeBefore: number = (at[key] - before[key]) / spanBefore
  const slopeAfter: number = (after[key] - at[key]) / spanAfter
  if (slopeBefore * slopeAfter <= 0) return 0
  return (2 * slopeBefore * slopeAfter) / (slopeBefore + slopeAfter)
}

/** A cubic through both keyframes whose speed carries on across them, so the mouth never stops and starts. */
function hermite(
  keyframes: readonly MouthKeyframe[],
  low: number,
  high: number,
  t: number,
  span: number,
  key: keyof MouthPose
): number {
  const t2: number = t * t
  const t3: number = t2 * t
  return (
    (2 * t3 - 3 * t2 + 1) * keyframes[low][key] +
    (t3 - 2 * t2 + t) * span * tangent(keyframes, low, key) +
    (-2 * t3 + 3 * t2) * keyframes[high][key] +
    (t3 - t2) * span * tangent(keyframes, high, key)
  )
}
