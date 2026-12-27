import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { RELEASES, KIND_LABEL } from '../src/lib/changelog.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const htmlPath = path.join(root, 'site', 'index.html')
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

const escapeHtml = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const formatDate = (iso) => {
  const [year, month, day] = iso.split('-')
  return `${day}/${month}/${year}`
}

const renderReleases = () =>
  RELEASES.slice(0, 2)
    .map((release, index) => {
      const groups = release.groups
        .map((group) =>
          [
            '<div class="release-group">',
            `<span class="kind ${group.kind}">${escapeHtml(KIND_LABEL[group.kind])}</span>`,
            '<ul>',
            ...group.items.map((item) => `<li>${escapeHtml(item)}</li>`),
            '</ul>',
            '</div>',
          ].join('\n'),
        )
        .join('\n')
      return [
        `<article class="release-card reveal" style="--d:${80 + index * 100}ms">`,
        '<div class="release-head">',
        `<span class="release-version">${escapeHtml(release.version)}</span>`,
        `<span class="release-date">${formatDate(release.date)}</span>`,
        '</div>',
        groups,
        '</article>',
      ].join('\n')
    })
    .join('\n')

const replaceBlock = (html, name, value) => {
  const start = `<!-- sinal:${name}:inicio -->`
  const end = `<!-- sinal:${name}:fim -->`
  if (!html.includes(start) || !html.includes(end)) {
    throw new Error(`Marcador sinal:${name} ausente em site/index.html`)
  }
  const pattern = new RegExp(`${escapeRegExp(start)}[\\s\\S]*?${escapeRegExp(end)}`, 'g')
  return html.replace(pattern, () => `${start}${value}${end}`)
}

const original = await readFile(htmlPath, 'utf8')
const eol = original.includes('\r\n') ? '\r\n' : '\n'
const normalized = original.replaceAll('\r\n', '\n')

let updated = replaceBlock(normalized, 'versao', escapeHtml(pkg.version))
updated = replaceBlock(updated, 'releases', `\n${renderReleases()}\n`)

if (eol !== '\n') updated = updated.replaceAll('\n', eol)

if (process.argv.includes('--check')) {
  if (updated !== original) {
    console.error('site/index.html está desatualizado. Rode bun run site:data.')
    process.exit(1)
  }
} else if (updated !== original) {
  await writeFile(htmlPath, updated, 'utf8')
}
