import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMouthTrack,
  sampleMouthTrack,
  type HanReader,
  type MouthPose,
  type MouthTrack
} from '../lipSync'

// One syllable of 150 ms: the vowel peaks at 40 % of it, the jitter changes its height by at most 5 %.
function peakOf(text: string, readHan?: HanReader): MouthPose {
  return sampleMouthTrack(buildMouthTrack(text, 150, readHan), 60)
}

test('kana vowels shape the mouth: あ opens wide, い spreads, う rounds', () => {
  assert.ok(peakOf('あ').open > 0.33)
  assert.ok(peakOf('い').form > 0.35)
  assert.ok(peakOf('う').form < -0.3)
  assert.ok(peakOf('か').open > 0.33)
  assert.ok(peakOf('ア').open > 0.33)
})

test('a small kana replaces the vowel of the kana before it', () => {
  assert.ok(peakOf('きゃ').open > 0.33)
  assert.ok(peakOf('きゃ').form < 0.2)
})

test('bilabials close the lips at the start of the syllable', () => {
  const track = buildMouthTrack('あま', 300)
  // ま starts at 150 ms, its lips are shut at 10 % and its vowel peaks at 55 %.
  assert.ok(sampleMouthTrack(track, 165).open < 0.05)
  assert.ok(sampleMouthTrack(track, 235).open > 0.3)
})

test('an exclamation is spoken more openly than a plain statement', () => {
  // う stays clear of the opening limit, so the boost shows. The first keyframe after the start is its peak.
  const plain: number = buildMouthTrack('う。').keyframes[1].open
  const exclaimed: number = buildMouthTrack('う！').keyframes[1].open
  assert.ok(exclaimed > plain)
})

test('す at the end of a phrase is devoiced', () => {
  // The first keyframe after the closed start is the peak of the first syllable.
  const devoiced: number = buildMouthTrack('す', 150).keyframes[1].open
  const voiced: number = buildMouthTrack('すう', 150).keyframes[1].open
  assert.ok(devoiced < voiced * 0.6)
})

function countPeaks(track: MouthTrack): number {
  return track.keyframes.filter((k, i, all): boolean => {
    return (
      i > 0 && i < all.length - 1 && k.open > all[i - 1].open + 0.0001 && k.open > all[i + 1].open
    )
  }).length
}

test('Chinese is read as moras through the injected pinyin reader', () => {
  const read: HanReader = (run: string): readonly string[] =>
    run === '你好' ? ['ni3', 'hao3'] : [...run].map((): string => 'ma1')
  const track = buildMouthTrack('你好', 600, read)
  // ni opens to i, which spreads the mouth.
  assert.ok(track.keyframes[1].form > 0.35)
  // hao is one mora on its most open vowel, a.
  assert.ok(Math.max(...track.keyframes.map((k): number => k.open)) > 0.25)
})

const readMa: HanReader = (run: string): readonly string[] => [...run].map((): string => 'ma1')

test('without a spread every character is one mora', () => {
  assert.equal(countPeaks(buildMouthTrack('今天天气真好', Infinity, readMa)), 6)
})

test('the mora count of a line varies by up to the spread around its character count', () => {
  const counts: number[] = []
  for (let i: number = 0; i < 12; i += 1) {
    const text: string = `${String.fromCodePoint(0x4e00 + i * 7)}今天天气真好，我们去公园玩吧${i}。`
    const characters: number = [...text].filter((c): boolean => /[\p{L}\p{N}]/u.test(c)).length
    const count: number = countPeaks(buildMouthTrack(text, Infinity, readMa, 5))
    assert.ok(Math.abs(count - characters) <= 5, `${count} moras for ${characters} characters`)
    assert.equal(countPeaks(buildMouthTrack(text, Infinity, readMa, 5)), count)
    counts.push(count - characters)
  }
  assert.ok(new Set(counts).size > 3)
  // Lines lose moras as well as gain them.
  assert.ok(counts.some((c: number): boolean => c < 0))
  assert.ok(counts.some((c: number): boolean => c > 0))
})

test('a Latin word is counted in syllables, not letters, when the count of a line varies', () => {
  // Nightcord has two vowel groups; the spread of a line this short is one
  const counts: Set<number> = new Set<number>()
  for (const text of ['Nightcord', 'Nightcord ', 'Nightcord  ', 'Nightcord   ', 'Nightcord    ']) {
    const count: number = countPeaks(buildMouthTrack(text, Infinity, undefined, 5))
    assert.ok(count >= 1 && count <= 3, `${count} moras for ${text}`)
    counts.add(count)
  }
  assert.ok(counts.size > 1)
})

test('a long run of consonants is read in linear time', () => {
  const startMs: number = performance.now()
  const track = buildMouthTrack(`${'b'.repeat(30000)}a`)
  assert.ok(performance.now() - startMs < 100)
  assert.ok(track.durationMs > 0)
})

test('a short line varies by less than the spread', () => {
  for (const text of ['你好', '你好吗', '今天天气']) {
    const count: number = countPeaks(buildMouthTrack(text, Infinity, readMa, 5))
    assert.ok(Math.abs(count - text.length) <= Math.floor(text.length / 2))
    assert.ok(count >= 1)
  }
})

test('a mora split off a diphthong takes its other vowel', () => {
  const read: HanReader = (run: string): readonly string[] => [...run].map((): string => 'ya1')
  // Find a line whose spread adds moras, then check the second shape of the first character is the i of ya.
  for (let i: number = 0; i < 40; i += 1) {
    const text: string = `${String.fromCodePoint(0x4e00 + i)}${String.fromCodePoint(0x4e50 + i)}`
    const track = buildMouthTrack(text, Infinity, read, 5)
    if (countPeaks(track) === 3) {
      const forms: number[] = track.keyframes
        .filter((k): boolean => k.open > 0.15)
        .map((k) => k.form)
      assert.ok(forms.some((form: number): boolean => form > 0.35))
      return
    }
  }
  assert.fail('no line gained a mora')
})

test('a neutral tone written as 0 is read, and digits are read as Chinese numbers', () => {
  const read: HanReader = (): readonly string[] => ['ma0']
  // ma0 is a quiet neutral tone, so a stays well below its full opening. The lips close first, so the
  // peak is the second keyframe.
  const quiet: number = buildMouthTrack('吗', Infinity, read).keyframes[2].open
  assert.ok(quiet > 0.2 && quiet < 0.35)
  // 4 is si, an i that spreads the mouth, where an unread digit would get a vowel from its code.
  assert.ok(buildMouthTrack('4').keyframes[1].form > 0.35)
})

test('a diphthong is one mora on its most open vowel: ya is an a, not an i', () => {
  const read: HanReader = (): readonly string[] => ['ya1']
  const peak = buildMouthTrack('呀', Infinity, read).keyframes[1]
  assert.ok(peak.open > 0.3)
  assert.ok(peak.form < 0.2)
})

test('Han characters without a reader still move the mouth, the same way every time', () => {
  const first = buildMouthTrack('今天天气真好', 1200)
  const second = buildMouthTrack('今天天气真好', 1200)
  assert.deepEqual(first, second)
  assert.ok(Math.max(...first.keyframes.map((k): number => k.open)) > 0.2)
})

test('latin words get one syllable per vowel group', () => {
  assert.equal(countPeaks(buildMouthTrack('hello', 400)), 2)
})

test('the mouth is not stretched over a long dwell and closes afterwards', () => {
  const track = buildMouthTrack('あ', 10000)
  assert.equal(track.durationMs, 190)
  const after: MouthPose = sampleMouthTrack(track, 5000)
  assert.equal(after.open, 0)
})

test('keyframes are ordered in time and openings stay within the parameter range', () => {
  const track = buildMouthTrack(
    'えっ、そうなの？ピカチュウ！ok, 今日は晴れ。',
    5000,
    (run: string) => [...run].map((): string => 'zhi4')
  )
  track.keyframes.forEach((k, i): void => {
    assert.ok(k.open >= 0 && k.open <= 1)
    assert.ok(k.form >= -1 && k.form <= 1)
    if (i > 0) assert.ok(k.timeMs >= track.keyframes[i - 1].timeMs)
  })
})

test('a long vowel lengthens the mora before it', () => {
  assert.equal(buildMouthTrack('あー').durationMs, buildMouthTrack('あ').durationMs * 2)
})

test('glides and finals pick the most open vowel: you is o, wei is e, yue is e', () => {
  const formOf = (syllable: string): number =>
    buildMouthTrack('字', Infinity, (): readonly string[] => [syllable]).keyframes[1].form
  assert.ok(formOf('you3') < 0)
  assert.ok(formOf('wei4') > 0.2)
  assert.ok(formOf('yue4') > 0.2)
})

test('a nasal ending closes the mouth almost completely at the end of the mora', () => {
  const nasal = buildMouthTrack('字', Infinity, (): readonly string[] => ['yong1'])
  const plain = buildMouthTrack('字', Infinity, (): readonly string[] => ['yo1'])
  assert.ok(nasal.keyframes[2].open < 0.1)
  assert.ok(plain.keyframes[2].open > 0.1)
})

test('without a duration the text is spoken at a natural pace', () => {
  assert.equal(buildMouthTrack('あいう').durationMs, 570)
})

test('text without anything to say produces a closed mouth', () => {
  const track = buildMouthTrack('', 1000)
  assert.equal(track.durationMs, 0)
  assert.deepEqual(sampleMouthTrack(track, 500), { open: 0, form: 0 })
})
