// Collects the licenses of everything that ends up in the app (npm packages bundled into the
// frontend and Rust crates reachable through normal dependencies) into src/assets/third-party-licenses.json,
// which the About page shows. Run it with `pnpm licenses:generate` after changing dependencies.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outputFile = join(root, 'src/assets/third-party-licenses.json')

const LICENSE_FILE_PATTERN = /^(licen[cs]e|copying|notice|unlicense|copyright)/i
const MAX_LICENSE_FILE_BYTES = 200 * 1024

// Fetched by `pnpm setup:live2d` at build time rather than installed from a package manager.
const BUNDLED_PACKAGES = [
  {
    name: 'Live2D Cubism Core for Web',
    version: '5-r.4',
    license: 'Live2D Proprietary Software License',
    url: 'https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html'
  },
  {
    name: 'Live2D Cubism 2 Core',
    version: '',
    license: 'Live2D (proprietary)',
    url: 'https://www.live2d.com/en/sdk/license/'
  }
]

const texts = new Map()

function licenseTextId(directory) {
  if (!existsSync(directory)) return undefined
  const files = readdirSync(directory)
    .filter((name) => LICENSE_FILE_PATTERN.test(name))
    .filter((name) => {
      const stats = statSync(join(directory, name))
      return stats.isFile() && stats.size <= MAX_LICENSE_FILE_BYTES
    })
    .sort()
  if (files.length === 0) return undefined

  const parts = files.map((name) => {
    const body = readFileSync(join(directory, name), 'utf8').replace(/\r\n/g, '\n').trim()
    return files.length > 1 ? `=== ${name} ===\n\n${body}` : body
  })
  const text = parts.join('\n\n')
  const id = createHash('sha1').update(text).digest('hex').slice(0, 12)
  texts.set(id, text)
  return id
}

// Frontend libraries are bundled by Vite, so many of them sit in devDependencies. Build once with
// source maps and read the packages that actually ended up in the output instead of trusting
// the dependency groups.
function npmPackages() {
  const buildDirectory = mkdtempSync(join(tmpdir(), 'mss-licenses-'))
  try {
    execFileSync(
      'pnpm',
      ['exec', 'vite', 'build', '--sourcemap', '--outDir', buildDirectory, '--emptyOutDir'],
      { cwd: root, stdio: 'ignore' }
    )

    const directories = new Set()
    for (const mapFile of listFiles(buildDirectory).filter((file) => file.endsWith('.map'))) {
      const map = JSON.parse(readFileSync(mapFile, 'utf8'))
      for (const source of map.sources ?? []) {
        const directory = packageDirectory(resolve(dirname(mapFile), source))
        if (directory) directories.add(directory)
      }
    }
    // pnpm can install one version several times for different peer sets.
    const byVersion = new Map()
    for (const pkg of [...directories].map(npmPackage))
      byVersion.set(`${pkg.name}@${pkg.version}`, pkg)
    return [...byVersion.values()]
  } finally {
    rmSync(buildDirectory, { recursive: true, force: true })
  }
}

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(directory, entry.name)) : [join(directory, entry.name)]
  )
}

/** Walks up from a bundled module to the package.json of the package in node_modules it belongs to. */
function packageDirectory(file) {
  const marker = `${sep}node_modules${sep}`
  if (!file.includes(marker)) return undefined
  let directory = dirname(file)
  while (directory.includes(marker)) {
    // Some packages ship nameless package.json files in subfolders (e.g. { "main": ... }).
    const manifestFile = join(directory, 'package.json')
    if (existsSync(manifestFile)) {
      const { name, version } = JSON.parse(readFileSync(manifestFile, 'utf8'))
      if (name && version) return directory
    }
    directory = dirname(directory)
  }
  return undefined
}

function npmPackage(directory) {
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  const declared = manifest.license ?? manifest.licenses
  const license = Array.isArray(declared)
    ? declared.map((entry) => entry.type ?? entry).join(' OR ')
    : (declared?.type ?? declared ?? 'Unknown')
  const repository =
    typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url
  return {
    name: manifest.name,
    version: manifest.version,
    license,
    url: manifest.homepage || repository?.replace(/^git\+/, '').replace(/\.git$/, '') || undefined,
    source: 'npm',
    text: licenseTextId(directory)
  }
}

function cargoPackages() {
  const stdout = execFileSync('cargo', ['metadata', '--format-version', '1', '--locked'], {
    cwd: join(root, 'src-tauri'),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
  const metadata = JSON.parse(stdout)
  const byId = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]))
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]))

  // Only crates linked into the app: follow normal dependencies, skip dev and build ones.
  const reachable = new Set()
  const queue = [metadata.resolve.root]
  while (queue.length > 0) {
    const id = queue.pop()
    if (reachable.has(id)) continue
    reachable.add(id)
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some((kind) => kind.kind === null)) queue.push(dep.pkg)
    }
  }
  reachable.delete(metadata.resolve.root)

  return [...reachable].map((id) => {
    const pkg = byId.get(id)
    return {
      name: pkg.name,
      version: pkg.version,
      license: pkg.license || (pkg.license_file ? 'See license file' : 'Unknown'),
      url: pkg.repository || pkg.homepage || undefined,
      source: 'cargo',
      text: licenseTextId(dirname(pkg.manifest_path))
    }
  })
}

const packages = [
  ...BUNDLED_PACKAGES.map((pkg) => ({ ...pkg, source: 'bundled' })),
  ...npmPackages(),
  ...cargoPackages()
].sort(
  (a, b) =>
    a.name.localeCompare(b.name, 'en') ||
    a.version.localeCompare(b.version, 'en', { numeric: true }) ||
    a.source.localeCompare(b.source)
)

const output = {
  packages,
  texts: Object.fromEntries([...texts].sort(([a], [b]) => a.localeCompare(b)))
}
writeFileSync(outputFile, JSON.stringify(output))

const missing = packages.filter((pkg) => pkg.source !== 'bundled' && !pkg.text)
console.log(
  `Wrote ${packages.length} packages and ${texts.size} license texts to ${outputFile}` +
    (missing.length > 0 ? `\nNo license file found for ${missing.length} package(s).` : '')
)
