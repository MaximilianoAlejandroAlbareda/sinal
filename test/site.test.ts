import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { KIND_LABEL, RELEASES } from '../src/lib/changelog'

const root = join(import.meta.dir, '..')
const siteDir = join(root, 'site')
const html = readFileSync(join(siteDir, 'index.html'), 'utf8')
const css = readFileSync(join(siteDir, 'site.css'), 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }

const REPO = 'https://github.com/MaximilianoAlejandroAlbareda/sinal'

const escapeHtml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const formatDate = (iso: string) => {
  const [year, month, day] = iso.split('-')
  return `${day}/${month}/${year}`
}

describe('site', () => {
  it('os dados gerados acompanham o changelog e o package.json', () => {
    const result = spawnSync(process.execPath, ['scripts/site-data.mjs', '--check'], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(result.status).toBe(0)
  })

  it('os botões baixam o instalador e a versão portátil do último release', () => {
    expect(html).toContain(`${REPO}/releases/latest/download/com.sinal.desktop-win-Setup.exe`)
    expect(html).toContain(`${REPO}/releases/latest/download/com.sinal.desktop-win-Portable.zip`)
    expect(html).not.toContain('href="#"')
  })

  it('mostra a versão atual e as duas versões mais recentes do changelog', () => {
    expect(html.split(pkg.version).length - 1).toBeGreaterThanOrEqual(3)

    for (const release of RELEASES.slice(0, 2)) {
      expect(html).toContain(`<span class="release-version">${release.version}</span>`)
      expect(html).toContain(`<span class="release-date">${formatDate(release.date)}</span>`)
      for (const group of release.groups) {
        expect(html).toContain(`<span class="kind ${group.kind}">${KIND_LABEL[group.kind]}</span>`)
        for (const item of group.items) {
          expect(html).toContain(`<li>${escapeHtml(item)}</li>`)
        }
      }
    }

    const older = RELEASES[2]
    if (older) expect(html).not.toContain(`<span class="release-version">${older.version}</span>`)
  })

  it('usa a fonte Inter local e traz a licença', () => {
    expect(css).not.toContain('fonts.googleapis.com')
    expect(css).not.toContain('@import')
    expect(css).toContain("url('inter-latin-wght-normal.woff2')")

    const font = join(siteDir, 'inter-latin-wght-normal.woff2')
    const license = join(siteDir, 'OFL.txt')
    expect(existsSync(font)).toBe(true)
    expect(existsSync(license)).toBe(true)
    expect(readFileSync(font).equals(readFileSync(join(root, 'src/assets/fonts/inter-latin-wght-normal.woff2')))).toBe(true)
    expect(readFileSync(license).equals(readFileSync(join(root, 'src/assets/fonts/OFL.txt')))).toBe(true)
  })

  it('publica o site no Cloudflare Pages no projeto sinal-site', () => {
    const workflow = readFileSync(join(root, '.github/workflows/site.yml'), 'utf8')
    expect(workflow).toContain('cloudflare/wrangler-action@v4')
    expect(workflow).toContain('pages deploy site --project-name=sinal-site')
    expect(workflow).toContain('secrets.CLOUDFLARE_API_TOKEN')
    expect(workflow).toContain('secrets.CLOUDFLARE_ACCOUNT_ID')
    expect(workflow).not.toContain('actions/deploy-pages')
    expect(workflow).not.toContain('github-pages')
    expect(html).not.toContain('github.io')
  })
})
