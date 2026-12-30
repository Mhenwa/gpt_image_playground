import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

const check = fileURLToPath(new URL('./check-main.mjs', import.meta.url))

it('生产来源必须是干净的二开 main，工作流只接受主线和同一提交的版本标签', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mhenwa-main-'))
  // 使用临时仓库的独立引用模拟远端，测试不依赖网络或开发者的 GitHub 凭据。
  const remote = join(dir, 'remote.git')
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'url.' + pathToFileURL(remote).href + '.insteadOf',
    GIT_CONFIG_VALUE_0: 'https://github.com/Mhenwa/gpt_image_playground.git',
    GIT_TERMINAL_PROMPT: '0',
    GITHUB_ACTIONS: 'false',
  }
  const cwd = join(dir, 'source')
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString().trim()
  const run = (ref?: string) => spawnSync(process.execPath, [check], {
    cwd, encoding: 'utf8',
    env: ref ? { ...env, GITHUB_ACTIONS: 'true', GITHUB_REF: ref } : env,
  })
  try {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env })
    execFileSync('git', ['init', '-q', '-b', 'main', cwd], { env })
    git('config', 'user.name', 'Local test')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'commit.gpgSign', 'false')
    writeFileSync(join(cwd, '.gitignore'), '.env.local\n')
    git('add', '.gitignore')
    git('commit', '-qm', 'base')
    git('push', remote, 'main')
    expect(run().stdout).toContain(git('rev-parse', 'HEAD'))
    git('switch', '-c', 'feature/test')
    expect(run().stderr).toContain('生产构建只能从 main')
    expect(run('refs/heads/feature/test').status).not.toBe(0)
    git('switch', '--detach')
    expect(run().status).not.toBe(0)
    expect(run('refs/tags/v1.0.0').status).toBe(0)
    expect(run('refs/tags/snapshot').status).not.toBe(0)
    git('switch', 'main')
    writeFileSync(join(cwd, '.env.local'), 'VITE_DEFAULT_API_URL=fixture\n')
    expect(run().stderr).toContain('本地环境文件')
    rmSync(join(cwd, '.env.local'))
    writeFileSync(join(cwd, 'file'), 'new')
    expect(run().stderr).toContain('干净的工作树')
    git('add', 'file')
    expect(run().status).not.toBe(0)
    git('commit', '-qm', 'local')
    expect(run().stderr).toContain('main 不一致')
    expect(run('refs/tags/v1.1.0').status).not.toBe(0)
    git('push', remote, 'main')
    expect(run().status).toBe(0)
    git('switch', '--detach', 'HEAD^')
    expect(run('refs/tags/v1.0.0').status).not.toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)
