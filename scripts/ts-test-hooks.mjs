import fs from 'node:fs'
import module from 'node:module'
import path from 'node:path'
import { URL, fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

if (typeof globalThis.document === 'undefined') {
  globalThis.document = { documentElement: { lang: '' } }
}

function resolveTsCandidate(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx')
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href
    }
  }
  return null
}

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    const queryIdx = specifier.indexOf('?')
    const cleanSpecifier = queryIdx === -1 ? specifier : specifier.slice(0, queryIdx)
    const querySuffix = queryIdx === -1 ? '' : specifier.slice(queryIdx)
    if (cleanSpecifier.startsWith('@/')) {
      const resolved = resolveTsCandidate(path.join(srcRoot, cleanSpecifier.slice(2)))
      if (resolved) {
        return { url: `${resolved}${querySuffix}`, shortCircuit: true }
      }
    }
    if (
      (cleanSpecifier.startsWith('./') || cleanSpecifier.startsWith('../')) &&
      context.parentURL
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL))
      const resolved = resolveTsCandidate(path.resolve(parentDir, cleanSpecifier))
      if (resolved) {
        return { url: `${resolved}${querySuffix}`, shortCircuit: true }
      }
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        !specifier.endsWith('.js')
      ) {
        return nextResolve(`${specifier}.js`, context)
      }
      throw error
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file://')) {
      const pathname = new URL(url).pathname
      if (/\.(?:svg|png|jpe?g|webp|gif|otf|ttf|woff2?|css)$/.test(pathname)) {
        return {
          format: 'module',
          source: `export default ${JSON.stringify(url)}\n`,
          shortCircuit: true
        }
      }
      if (pathname.endsWith('.ts') || pathname.endsWith('.tsx')) {
        const filename = fileURLToPath(url)
        const sourceText = fs.readFileSync(filename, 'utf8')
        const transpiled = ts.transpileModule(sourceText, {
          fileName: filename,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            verbatimModuleSyntax: false
          }
        })
        return {
          format: 'module',
          source: transpiled.outputText,
          shortCircuit: true
        }
      }
    }
    return nextLoad(url, context)
  }
})
