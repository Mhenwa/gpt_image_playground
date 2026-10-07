import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApiUrl, normalizeBaseUrl, shouldUseApiProxy } from './devProxy'

beforeEach(() => {
  vi.stubEnv('VITE_DOCKER_DEPLOYMENT', 'false')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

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

describe('buildApiUrl', () => {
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
})
