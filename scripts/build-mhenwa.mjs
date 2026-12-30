// 从同一份源码生成网页和容器启动时的预置校验脚本。仅把部署所需的文件传给 Docker。
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { checkMain, mainRef, repository } from './check-main.mjs'

const revision = checkMain()
const dockerfile = readFileSync('deploy/Dockerfile', 'utf8')
const env = Object.fromEntries(
  [...dockerfile.matchAll(/^ENV (VITE_\w+)=(__VITE_\w+_PLACEHOLDER__)$/gm)].map(([, key, value]) => [key, value]),
)
if (!env.VITE_DEFAULT_API_URL) throw new Error('未找到 Docker 构建占位符')

// 占位符只传给构建进程，避免覆盖本地测试或开发环境的配置。
execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], {
  stdio: 'inherit',
  env: { ...process.env, ...env },
})
const scripts = readdirSync('dist/assets').filter((file) => file.endsWith('.js'))
  .map((file) => readFileSync(join('dist/assets', file), 'utf8')).join('\n')
for (const token of Object.values(env)) {
  if (!scripts.includes(token)) throw new Error(`网页缺少容器启动占位符 ${token}`)
}

const dir = mkdtempSync(join(resolve(process.argv[2] || tmpdir()), 'mhenwa-playground-'))
const validator = join(dir, 'embedDefaultConfig.mjs')
await build({
  entryPoints: ['scripts/embedDefaultConfig.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: validator,
})
const preset = resolve('deploy/gpt-image-config.mhenwa.json')
const result = execFileSync(process.execPath, [validator], {
  encoding: 'utf8',
  env: { ...process.env, DEFAULT_API_URL: preset },
})
if (result !== 'embedded-config:' + readFileSync(preset).toString('base64')) {
  throw new Error('容器启动脚本未正确嵌入预置配置')
}

mkdirSync(join(dir, 'deploy'))
for (const file of ['Dockerfile.mhenwa', 'nginx.conf', 'migrate-api-env.envsh', 'inject-api-url.sh']) {
  copyFileSync(join('deploy', file), join(dir, 'deploy', file))
}
cpSync('dist', join(dir, 'dist'), { recursive: true })
if (checkMain() !== revision) throw new Error('构建期间主线发生变化，请重新构建')
const release = {
  repository,
  ref: mainRef,
  revision,
  version: JSON.parse(readFileSync('package.json', 'utf8')).version,
  builtAt: new Date().toISOString(),
}
writeFileSync(join(dir, 'release.json'), JSON.stringify(release, null, 2) + '\n')
console.log(`生产提交 ${revision}`)
console.log(`Docker 构建目录 ${dir}`)
