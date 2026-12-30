import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

export const repository = 'https://github.com/Mhenwa/gpt_image_playground'
export const mainRef = 'refs/heads/main'

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', timeout: 30000 }).trim()
}

// GitHub 检出标签时 HEAD 可以分离，仍需核对实际提交与二开仓库 main 完全一致。
export function checkMain(githubRef) {
  if (githubRef !== undefined) {
    if (githubRef !== mainRef && !/^refs\/tags\/v[^/]+$/.test(githubRef)) {
      throw new Error('发布工作流只接受 main 或指向 main 的版本标签')
    }
  } else if (git('branch', '--show-current') !== 'main') {
    throw new Error('生产构建只能从 main 分支运行，请先合并并推送到 Mhenwa/main')
  }
  if (git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')) {
    throw new Error('生产构建要求干净的工作树，请先处理未提交的改动')
  }
  if (git('ls-files', '--others', '--ignored', '--exclude-standard', '--', '.env', '.env.local', '.env.production', '.env.production.local')) {
    throw new Error('生产构建不能读取未纳入版本控制的本地环境文件')
  }
  const revision = git('rev-parse', '--verify', 'HEAD')
  const remote = git('ls-remote', '--exit-code', repository + '.git', mainRef)
  if (!/^[a-f0-9]{40}$/.test(revision) || remote !== revision + '\t' + mainRef) {
    throw new Error('当前提交与 GitHub 上 Mhenwa/gpt_image_playground 的 main 不一致')
  }
  return revision
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Mhenwa/main', checkMain(process.env.GITHUB_ACTIONS === 'true' ? (process.env.GITHUB_REF || '') : undefined))
}
