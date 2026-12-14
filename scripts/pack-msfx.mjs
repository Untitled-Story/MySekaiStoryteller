// Wraps a Noa `.noap` effect package into an `.msfx` package that the editor can import.
//
//   node scripts/pack-msfx.mjs <input.noap> <output.msfx> [options]
//
//   --ppu <number>            Stage pixels per Unity unit at 1080 px height (default 150)
//   --root-scale <number>     Scale of the host canvas above the entry root (default 0.01)
//   --no-overlay              Keep the emitter groups at their authored positions
//   --scale <number>          Default scale of the effect (default 1)
//   --offset <x,y>            Default offset in reference pixels from the anchor, y down (default 0,0)
//   --align <path>            Node path below the entry root to overlay on its parent, e.g. `root/*`
//                             (repeatable)
//   --sorting-layer <id=rank> Draw rank for a Unity sorting layer ID (repeatable)
//   --entry <id>              Entry point to play; defaults to the package's own default

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { zipSync } from 'fflate'

const NOAP_FILE = 'effect.noap'

function parseArguments(argv) {
  const positional = []
  const options = {
    ppu: undefined,
    scale: undefined,
    offset: undefined,
    align: [],
    sortingLayers: {},
    entry: undefined
  }

  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (!argument.startsWith('--')) {
      positional.push(argument)
      continue
    }
    if (argument === '--no-overlay') {
      options.noOverlay = true
      continue
    }
    const value = argv[++index]
    if (value === undefined) throw new Error(`${argument} needs a value`)
    switch (argument) {
      case '--ppu':
        options.ppu = Number(value)
        break
      case '--root-scale':
        options.rootScale = Number(value)
        break
      case '--scale':
        options.scale = Number(value)
        break
      case '--offset': {
        const [x, y] = value.split(',').map(Number)
        if (!Number.isFinite(x) || !Number.isFinite(y))
          throw new Error(`--offset expects <x>,<y>, got ${value}`)
        options.offset = { x, y }
        break
      }
      case '--align':
        if (value.length === 0) throw new Error('--align must not be empty')
        options.align.push(value)
        break
      case '--sorting-layer': {
        const [id, rank] = value.split('=')
        if (!/^-?\d+$/.test(id ?? '') || !Number.isFinite(Number(rank))) {
          throw new Error(`--sorting-layer expects <id>=<rank>, got ${value}`)
        }
        options.sortingLayers[id] = Number(rank)
        break
      }
      case '--entry':
        options.entry = Number(value)
        break
      default:
        throw new Error(`Unknown option ${argument}`)
    }
  }

  if (positional.length !== 2) {
    throw new Error('Usage: node scripts/pack-msfx.mjs <input.noap> <output.msfx> [options]')
  }
  if (options.ppu !== undefined && (!Number.isFinite(options.ppu) || options.ppu <= 0)) {
    throw new Error('--ppu must be a positive finite number')
  }
  if (
    options.rootScale !== undefined &&
    (!Number.isFinite(options.rootScale) || options.rootScale <= 0)
  ) {
    throw new Error('--root-scale must be a positive finite number')
  }
  if (options.scale !== undefined && (!Number.isFinite(options.scale) || options.scale <= 0)) {
    throw new Error('--scale must be a positive finite number')
  }
  if (options.entry !== undefined && (!Number.isInteger(options.entry) || options.entry < 0)) {
    throw new Error('--entry must be a non-negative integer')
  }
  return { input: positional[0], output: positional[1], options }
}

function main() {
  const { input, output, options } = parseArguments(process.argv.slice(2))
  const noap = readFileSync(input)

  const host = {}
  if (options.ppu !== undefined) host.pixelsPerUnit = options.ppu
  if (options.rootScale !== undefined) host.rootScale = options.rootScale
  if (options.noOverlay) host.overlay = false
  if (options.scale !== undefined) host.scale = options.scale
  if (options.offset !== undefined) host.offset = options.offset
  if (Object.keys(options.sortingLayers).length > 0) host.sortingLayers = options.sortingLayers
  if (options.align.length > 0) host.align = options.align

  const manifest = {
    format: 'msfx/1',
    noap: {
      file: NOAP_FILE,
      sha256: createHash('sha256').update(noap).digest('hex'),
      ...(options.entry !== undefined ? { entryId: options.entry } : {})
    },
    ...(Object.keys(host).length > 0 ? { host } : {})
  }

  // The `.noap` is already compressed, so it is stored as is.
  const archive = zipSync({
    'manifest.json': [Buffer.from(JSON.stringify(manifest, null, 2)), { level: 6 }],
    [NOAP_FILE]: [new Uint8Array(noap), { level: 0 }]
  })
  writeFileSync(output, archive)
  console.log(`${basename(input)} -> ${output} (${archive.length} bytes)`)
}

main()
