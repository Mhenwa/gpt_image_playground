import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Docker Nginx 配置', () => {
  it('跨站请求只发送来源站点', () => {
    const config = readFileSync(new URL('./nginx.conf', import.meta.url), 'utf8')
    expect(config).toMatch(/^    add_header Referrer-Policy "strict-origin-when-cross-origin" always;$/m)
  })

  it.each(['/api-chatgpt2api/', '/api-proxy/', '/api-proxy/new-api/v1/', '/api-proxy/new-api/v1beta/models/'])('%s 限制请求方法', (path) => {
    const config = readFileSync(new URL('./nginx.conf', import.meta.url), 'utf8')
    const block = config.split(`location ${path} {`)[1]
    expect(block).toMatch(/^\s*limit_except GET POST OPTIONS\s*\{\s*deny all;\s*\}/)
    expect(block.split('proxy_pass')[0]).toContain('if ($playground_api_method_allowed = 0)')
  })

  it('仅允许两个固定服务及 New API 的模型列表接受 GET', () => {
    const config = readFileSync(new URL('./nginx.conf', import.meta.url), 'utf8')
    expect(config.match(/~\^GET:[^ ]+/g)).toEqual([
      '~^GET:/api-proxy/models$', '~^GET:/api-proxy/new-api/v1/models$', '~^GET:/api-proxy/new-api/v1beta/models$', '~^GET:/api-chatgpt2api/models$',
    ])
    expect(config).toContain('proxy_pass https://image2.mhenwa.cc/v1/;')
  })

  it.skipIf(process.platform === 'win32').each([
    ['http://v1', 'http://v1'],
    ['https://api.example.com', 'https://api.example.com'],
    ['https://api.example.com/v1', 'https://api.example.com'],
    ['https://api.example.com/v1/', 'https://api.example.com'],
    ['https://api.example.com/gateway/v1', 'https://api.example.com/gateway'],
    ['https://api.example.com/gateway/v1beta/', 'https://api.example.com/gateway'],
    ['https://api.example.com/gateway/api/v3/', 'https://api.example.com/gateway'],
    ['http://v1beta:8080/v1/tenant/v1', 'http://v1beta:8080/v1/tenant'],
  ])('用 POSIX sh 从 %s 提取根地址', (target, root) => {
    execFileSync('sh', ['-c', '. ./deploy/migrate-api-env.envsh && test "$NEW_API_PROXY_ROOT" = "$1"', 'sh', root], {
      env: { ...process.env, API_PROXY_URL: target }, stdio: 'inherit',
    })
  })
})
