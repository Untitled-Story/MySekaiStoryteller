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
  realpathSync,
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
    url: 'https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html',
    // The notice in the header of live2dcubismcore.js.
    text: [
      'Copyright(c) Live2D Inc. All rights reserved.',
      '',
      'Use of this source code is governed by the Live2D Proprietary Software license that can be',
      'found at https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html.',
      '',
      'This is proprietary software, not open source.'
    ].join('\n')
  },
  {
    name: 'Live2D Cubism 2 Core',
    version: '',
    license: 'Live2D (proprietary)',
    url: 'https://www.live2d.com/en/sdk/license/',
    text: [
      'live2d.min.js is the Cubism 2 runtime of Live2D Inc. It is downloaded by `pnpm setup:live2d`',
      'from a third-party mirror (https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js)',
      'and carries no license text of its own.',
      '',
      'It is distributed under Live2D license terms, not an open-source license. See',
      'https://www.live2d.com/en/sdk/license/ for those terms.'
    ].join('\n')
  }
]

const texts = new Map()

function addText(text) {
  const id = createHash('sha1').update(text).digest('hex').slice(0, 12)
  texts.set(id, text)
  return id
}

function licenseTextId(directory) {
  if (!existsSync(directory)) return undefined
  const files = readdirSync(directory)
    .filter((name) => LICENSE_FILE_PATTERN.test(name))
    // e.g. LICENSE.spdx, which only names the license.
    .filter((name) => !name.toLowerCase().endsWith('.spdx'))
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
  return addText(parts.join('\n\n'))
}

// Frontend libraries are bundled by Vite, so many of them sit in devDependencies. Build once with
// source maps and read the packages that actually ended up in the output instead of trusting
// the dependency groups.
function npmPackages() {
  const buildDirectory = mkdtempSync(join(tmpdir(), 'mss-licenses-'))
  try {
    // Run Vite through the current Node: a bare `pnpm` is a .cmd shim on Windows and does not spawn.
    execFileSync(
      process.execPath,
      [
        join(root, 'node_modules', 'vite', 'bin', 'vite.js'),
        'build',
        '--sourcemap',
        '--outDir',
        buildDirectory,
        '--emptyOutDir'
      ],
      { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }
    )

    const directories = new Set()
    for (const mapFile of listFiles(buildDirectory).filter((file) => file.endsWith('.map'))) {
      const map = JSON.parse(readFileSync(mapFile, 'utf8'))
      for (const source of map.sources ?? []) {
        const directory = packageDirectory(resolve(dirname(mapFile), source))
        if (directory) directories.add(directory)
      }
    }
    for (const directory of cssImportedPackageDirectories()) directories.add(directory)
    // pnpm can install one version several times for different peer sets.
    const byVersion = new Map()
    for (const pkg of [...directories].map(npmPackage))
      byVersion.set(`${pkg.name}@${pkg.version}`, pkg)
    return [...byVersion.values()]
  } finally {
    rmSync(buildDirectory, { recursive: true, force: true })
  }
}

// Packages pulled in with a CSS @import (tailwindcss, tw-animate-css) never show up in the
// JavaScript source maps although their styles ship in the built CSS.
function cssImportedPackageDirectories() {
  const directories = []
  for (const file of listFiles(join(root, 'src')).filter((name) => name.endsWith('.css'))) {
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(
      /@import\s+['"]([^'"]+)['"]/g
    )) {
      if (/^[./]|^https?:/.test(specifier)) continue
      const parts = specifier.split('/')
      const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
      const directory = join(root, 'node_modules', name)
      if (existsSync(directory)) directories.push(realpathSync(directory))
    }
  }
  return directories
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

/** Turns the forms package.json uses (shorthands, git:// and git+ URLs) into a web address. */
function webUrl(raw) {
  if (!raw) return undefined
  let url = raw
    .trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
  if (url.startsWith('git://')) url = url.replace('git://', 'https://')
  else if (/^(ssh:\/\/)?git@/.test(url))
    url = url.replace(/^(ssh:\/\/)?git@([^:/]+)[:/]/, 'https://$2/')
  else if (url.startsWith('github:')) url = `https://github.com/${url.slice('github:'.length)}`
  else if (/^[\w.-]+\/[\w.-]+$/.test(url)) url = `https://github.com/${url}`
  return /^https?:\/\//.test(url) ? url : undefined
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
    url: webUrl(manifest.homepage) ?? webUrl(repository),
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
      url: webUrl(pkg.repository) ?? webUrl(pkg.homepage),
      source: 'cargo',
      text: licenseTextId(dirname(pkg.manifest_path))
    }
  })
}

const npm = npmPackages()
const cargo = cargoPackages()

// The Tauri plugin npm packages only ship an SPDX stub; the crate of the same plugin carries the
// real license files.
for (const pkg of npm) {
  if (pkg.text || !pkg.name.startsWith('@tauri-apps/plugin-')) continue
  const crateName = `tauri-plugin-${pkg.name.slice('@tauri-apps/plugin-'.length)}`
  pkg.text = cargo.find((crate) => crate.name === crateName)?.text
}

const bundled = BUNDLED_PACKAGES.map(({ text, ...pkg }) => ({
  ...pkg,
  source: 'bundled',
  text: addText(text)
}))

// Monorepos (radix-ui/primitives, objc2, rust-phf, ...) keep one license file at the repository
// root that is not part of every package. Reuse the text of a package from the same repository
// that carries the same license.
const textByRepository = new Map()
for (const pkg of [...npm, ...cargo]) {
  const key = `${pkg.url}\n${pkg.license}`
  if (pkg.url && pkg.text && !textByRepository.has(key)) textByRepository.set(key, pkg.text)
}
for (const pkg of [...npm, ...cargo]) {
  if (!pkg.text && pkg.url) pkg.text = textByRepository.get(`${pkg.url}\n${pkg.license}`)
}

// These licenses have a fixed text with no copyright holder in it, so any copy of the text will do.
// (MIT, BSD and ISC name the holder and cannot be reused this way.)
const FIXED_TEXT_LICENSES = new Set(['MPL-2.0', 'Apache-2.0'])
const fixedTextByLicense = new Map()
for (const pkg of [...npm, ...cargo]) {
  if (FIXED_TEXT_LICENSES.has(pkg.license) && pkg.text && !fixedTextByLicense.has(pkg.license)) {
    fixedTextByLicense.set(pkg.license, pkg.text)
  }
}
for (const pkg of [...npm, ...cargo]) {
  if (!pkg.text) pkg.text = fixedTextByLicense.get(pkg.license)
}

const packages = [...bundled, ...npm, ...cargo].sort(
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

const missing = packages.filter((pkg) => !pkg.text)
console.log(
  `Wrote ${packages.length} packages and ${texts.size} license texts to ${outputFile}` +
    (missing.length > 0 ? `\nNo license file found for ${missing.length} package(s).` : '')
)
