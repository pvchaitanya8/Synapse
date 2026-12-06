/** Build the actual application/fixtures without reading personal dotenv files,
 * running a server, uploading source maps, or reusing an old output directory.
 * Invoke only through the approved named pipeline lane.
 */
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, version } from 'vite'

const release = process.argv.length === 3 && process.argv[2] === '--web-release'
if (process.argv.length > 2 && !release) throw new Error('Unexpected build arguments.')
if (release && Object.keys(process.env).some(name => /^(?:VITE_|SENTRY_AUTH_TOKEN$)/i.test(name))) {
  throw new Error('Remove inherited frontend settings and upload authorization before building a Web release.')
}
const mode = release ? 'production' : 'e2e'
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const root = resolve(desktop, '..')
const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const output = join(root, '.pipeline-local', 'desktop-builds', randomUUID())
await mkdir(output, { recursive: true })
const envDir = join(output, 'empty-env')
await mkdir(envDir)
const outDir = join(output, 'dist')
await build({ root: desktop, configFile: join(desktop, 'vite.config.ts'), mode, envDir,
  ...(release ? { define: { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('https://native-disabled.example.invalid') } } : {}),
  build: { outDir, emptyOutDir: false, ...(release ? { sourcemap: false } : {}) } })
if (!(await stat(join(outDir, 'index.html'))).isFile()) throw new Error('Qualified entry point missing')
const hashes = {}
async function inspect(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) await inspect(path)
    else if (entry.isFile()) {
      const bytes = await readFile(path)
      if (release && /\.(?:js|css|html)$/.test(path) && bytes.includes('up.railway.app')) {
        throw new Error('A Web release cannot embed the historical native API host.')
      }
      hashes[relative(outDir, path).replaceAll('\\', '/')] = createHash('sha256').update(bytes).digest('hex')
    }
    else throw new Error('Unexpected build-output entry')
  }
}
await inspect(outDir)
if (release && Object.keys(hashes).some(name => name.endsWith('.map') || (name.endsWith('.html') && name !== 'index.html'))) {
  throw new Error('A web release must contain only the application entry point and no source maps.')
}
process.stdout.write(JSON.stringify({ source_sha: source, vite: version, mode,
  dotenv: 'fresh empty envDir; process credentials removed by supervising lane',
  listener_started: false, source_map_upload: false,
  output: relative(root, outDir).replaceAll('\\', '/'), output_hashes: hashes }) + '\n')
