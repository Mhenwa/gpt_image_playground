import { afterEach, describe, expect, it, vi } from 'vitest'
import { shouldUseApiProxy, buildApiUrl, buildProfileApiUrl, normalizeBaseUrl, normalizeDevProxyConfig, normalizeNewApiBaseUrl } from './devProxy'

describe('normalizeBaseUrl', () => {
  it('preserves a trailing slash used for direct endpoint joining', () => {
    expect(normalizeBaseUrl('https://api.example.com/')).toBe('https://api.example.com/')
    expect(normalizeBaseUrl('api.example.com/custom/')).toBe('https://api.example.com/custom/')
    expect(normalizeBaseUrl('https://api.example.com/custom///')).toBe('https://api.example.com/custom/')
  })

  it('keeps the existing normalization when there is no trailing slash', () => {
    expect(normalizeBaseUrl('https://api.example.com')).toBe('https://api.example.com')
    expect(normalizeBaseUrl('https://api.example.com/custom')).toBe('https://api.example.com/custom/v1')
  })
})

describe('New API 版本前缀', () => {
  it.each([
    ['https://example.test', ''], ['https://example.test/', ''], ['example.test/v1', ''], ['https://example.test/v1/', ''],
    ['https://example.test/prefix', '/prefix'], ['https://example.test/prefix/', '/prefix'],
    ['https://example.test/prefix/v1', '/prefix'], ['https://example.test/prefix/v1///', '/prefix'],
    ['https://example.test/prefix/v1beta/', '/prefix'], ['https://example.test/prefix/api/v3/', '/prefix'], ['https://example.test/v1/tenant/v1', '/v1/tenant'],
    ['https://example.test/gateway-v1/', '/gateway-v1'], ['https://example.test/v10', '/v10'],
  ])('保留 %s 的部署路径并选择版本', (baseUrl, prefix) => {
    const profile = { provider: 'new-api', baseUrl }
    expect(normalizeNewApiBaseUrl(baseUrl)).toBe(`https://example.test${prefix}`)
    expect(buildProfileApiUrl(profile, 'models', null, false)).toBe(`https://example.test${prefix}/v1/models`)
    expect(buildProfileApiUrl(profile, 'models/m:generateContent', null, false, 'v1beta'))
      .toBe(`https://example.test${prefix}/v1beta/models/m:generateContent`)
  })

  it.each([
    ['https://example.test/v1/tenant/v1', 'https://example.test/v1/tenant'],
    ['https://example.test/tenant/v1beta/', 'https://example.test/tenant'],
    ['http://v1', 'http://v1'],
  ])('开发代理从原始目标 %s 提取部署路径', (target, root) => {
    expect(normalizeDevProxyConfig({ target })).toMatchObject({ target: normalizeBaseUrl(target), newApiRoot: root })
  })

  it.each(['https://', 'not a host', 'ftp://example.test/path', '/relative', 'http:/example.test', 'file:///tmp/file'])('直连拒绝无效的 API 地址 %s', (baseUrl) => {
    expect(() => buildProfileApiUrl({ provider: 'new-api', baseUrl }, 'models', null, false)).toThrow('API URL 格式无效')
  })

  it('代理由部署端选择站点，前端只发送版本和接口路径', () => {
    const profile = { provider: 'new-api', baseUrl: 'https://ignored.example/v1' }
    expect(buildProfileApiUrl(profile, 'responses', null, true)).toBe('/api-proxy/new-api/v1/responses')
    const proxy = normalizeDevProxyConfig({ prefix: '/proxy', enabled: true, target: 'https://example.test/prefix/v1' })
    expect(buildProfileApiUrl(profile, 'models/m:generateContent', proxy, true, 'v1beta')).toBe('/proxy/new-api/v1beta/models/m:generateContent')
  })
})

describe('buildApiUrl', () => {
  it('uses the same-origin proxy prefix when API proxy is enabled', () => {
    expect(buildApiUrl('http://api.example.com/v1', 'images/edits', null, true)).toBe(
      '/api-proxy/images/edits',
    )
  })

  it('leaves API versioning to the proxy target when proxying', () => {
    expect(buildApiUrl('http://api.example.com', 'images/generations', null, true)).toBe(
      '/api-proxy/images/generations',
    )
  })

  it('uses a configured proxy prefix when one is available', () => {
    expect(
      buildApiUrl(
        'http://api.example.com/v1',
        'responses',
        {
          enabled: true,
          prefix: '/openai-proxy',
          target: 'http://api.example.com/v1',
          newApiRoot: 'http://api.example.com',
          changeOrigin: true,
          secure: false,
        },
        true,
      ),
    ).toBe('/openai-proxy/responses')
  })

  it('uses the configured API URL directly when API proxy is disabled', () => {
    expect(buildApiUrl('http://api.example.com/v1', 'responses', null, false)).toBe(
      'http://api.example.com/v1/responses',
    )
  })

  it('joins the endpoint directly when the API URL ends with a slash', () => {
    expect(buildApiUrl('https://api.example.com/', '/custom/image-tasks', null, false)).toBe(
      'https://api.example.com/custom/image-tasks',
    )
  })

  it('preserves a base path when directly joining an API URL', () => {
    expect(buildApiUrl('api.example.com/custom/', 'tasks/123', null, false)).toBe(
      'https://api.example.com/custom/tasks/123',
    )
  })

  it('normalizes an API URL before directly joining an endpoint', () => {
    expect(buildApiUrl('https://user:password@api.example.com/', 'responses', null, false)).toBe(
      'https://api.example.com/responses',
    )
  })

  it('directly joins an OpenAI endpoint when its API URL ends with a slash', () => {
    expect(buildApiUrl('https://api.example.com/', 'responses', null, false)).toBe(
      'https://api.example.com/responses',
    )
  })

  it('completes a custom API version such as v1beta', () => {
    expect(buildApiUrl('https://api.example.com', 'models/m:generateContent', null, false, 'v1beta')).toBe(
      'https://api.example.com/v1beta/models/m:generateContent',
    )
    expect(buildApiUrl('https://api.example.com/proxy', 'models/m:generateContent', null, false, 'v1beta')).toBe(
      'https://api.example.com/proxy/v1beta/models/m:generateContent',
    )
    expect(buildApiUrl('https://api.example.com/v1beta', 'models/m:generateContent', null, false, 'v1beta')).toBe(
      'https://api.example.com/v1beta/models/m:generateContent',
    )
    expect(buildApiUrl('https://api.example.com/proxy/', 'models/m:generateContent', null, false, 'v1beta')).toBe(
      'https://api.example.com/proxy/models/m:generateContent',
    )
  })
})

describe('Mhenwa Docker routes', () => {
  afterEach(() => { vi.unstubAllEnvs() })
  it('routes every chatgpt2api endpoint to its fixed Docker proxy', () => {
    vi.stubEnv('VITE_DOCKER_DEPLOYMENT', 'true')
    for (const baseUrl of ['https://image2.mhenwa.cc/v1', ' https://image2.mhenwa.cc/v1/ ']) {
      for (const path of ['models', 'images/generations', '/images/edits', 'responses']) {
        expect(buildApiUrl(baseUrl, path, null, true)).toBe(`/api-chatgpt2api/${path.replace(/^\/+/, '')}`)
      }
    }
    expect(buildApiUrl('https://api.mhenwa.cc/v1', 'models', null, true)).toBe('/api-proxy/models')
  })

  it('does not select the second proxy for untrusted variants of its fixed address', () => {
    vi.stubEnv('VITE_DOCKER_DEPLOYMENT', 'true')
    for (const baseUrl of [
      'http://image2.mhenwa.cc/v1',
      'https://image2.mhenwa.cc.evil.example/v1',
      'https://image2.mhenwa.cc@evil.example/v1',
      'https://user:password@image2.mhenwa.cc/v1',
      'https://image2.mhenwa.cc:8443/v1',
      'https://image2.mhenwa.cc/v1/extra',
      'https://image2.mhenwa.cc/v10',
      'https://image2.mhenwa.cc/v1?target=evil.example',
      'https://image2.mhenwa.cc/v1#extra',
      'https://image2.mhenwa.cc/v1?',
      'https://image2.mhenwa.cc/v1#',
    ]) {
      expect(buildApiUrl(baseUrl, 'models', null, true)).toBe('/api-proxy/models')
    }
  })

  it('leaves non-Docker proxy selection unchanged for the same address', () => {
    expect(buildApiUrl('https://image2.mhenwa.cc/v1', 'models', null, true)).toBe('/api-proxy/models')
  })

  it('uses the direct chatgpt2api URL when proxying is disabled', () => {
    vi.stubEnv('VITE_DOCKER_DEPLOYMENT', 'true')
    expect(buildApiUrl('https://image2.mhenwa.cc/v1', 'models', null, false)).toBe('https://image2.mhenwa.cc/v1/models')
  })

  it('keeps the two upstream routes separate when the deployment locks proxying on', () => {
    vi.stubEnv('VITE_DOCKER_DEPLOYMENT', 'true')
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
    const useApiProxy = shouldUseApiProxy(false, null)
    expect(useApiProxy).toBe(true)
    expect(buildApiUrl('https://image2.mhenwa.cc/v1', 'models', null, useApiProxy)).toBe('/api-chatgpt2api/models')
    expect(buildApiUrl('https://api.mhenwa.cc/v1', 'models', null, useApiProxy)).toBe('/api-proxy/models')
  })
})
