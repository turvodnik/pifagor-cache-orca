import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const git = (...args) => execFileSync('git', ['-C', root, ...args], {
  env: { PATH: process.env.PATH, TZ: 'UTC', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
})
const files = ['docs/images/cover.png', 'docs/images/icon.png', 'orca-plugin.json', 'src/lang.mjs', 'src/panel.tsx', 'src/store.mjs', 'src/view.mjs', 'src/worker.mjs']
const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--dry-run')) {
  throw new Error('Использование: node scripts/package.mjs [--dry-run]')
}

// Берём единый снимок Git. Проверка ниже отклоняет несохранённые в нём изменения.
const tree = git('rev-parse', 'HEAD^{tree}').toString().trim()
git('diff', '--quiet', tree, '--', ...files)
const entries = git('ls-tree', '-r', tree, '--', ...files).toString().trimEnd().split('\n')
if (entries.length !== files.length || entries.some(line => !line.startsWith('100644 blob '))) {
  throw new Error('В снимке должны быть все обычные файлы плагина.')
}
const manifest = JSON.parse(git('show', tree + ':orca-plugin.json'))
if (manifest.id !== 'pf-orca-cache-warmer' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
  throw new Error('Неожиданное имя или версия в orca-plugin.json.')
}
const name = manifest.id + '-' + manifest.version + '.zip'
const archive = git('-c', 'core.autocrlf=false', 'archive', '--format=zip', '-0',
  '--mtime=2000-01-01T00:00:00Z', tree, '--', ...files)
// Git учитывает export-ignore и export-subst, в том числе локальные атрибуты.
// Сверяем фактический ZIP с исходными объектами до записи обоих результатов.
const readArchive = (...args) => execFileSync('/usr/bin/tar', args, { input: archive })
const paths = readArchive('-tf', '-').toString().trimEnd().split('\n').sort()
const expected = [...files, 'docs/', 'docs/images/', 'src/'].sort()
if (paths.length !== expected.length || paths.some((path, index) => path !== expected[index])) {
  throw new Error('Состав ZIP отличается от обязательного списка файлов.')
}
for (const file of files) {
  if (!readArchive('-xOf', '-', file).equals(git('cat-file', 'blob', tree + ':' + file))) {
    throw new Error('Содержимое ZIP отличается от объекта Git: ' + file)
  }
}
const checksum = createHash('sha256').update(archive).digest('hex') + '  ' + name + '\n'
if (!args.length) {
  const out = join(root, 'workspace', 'artifacts')
  await mkdir(out, { recursive: true })
  for (const [file, data] of [[name, archive], [name + '.sha256', checksum]]) {
    const temporary = join(out, file + '.' + randomUUID() + '.tmp')
    try {
      await writeFile(temporary, data, { flag: 'wx' })
      await rename(temporary, join(out, file))
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
process.stdout.write(checksum)
