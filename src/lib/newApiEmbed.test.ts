// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, getGalleryApiProfile, getAgentTextApiProfile } from '../providers'
import { DEFAULT_PARAMS } from '../types'
import { callImageApi } from '../providers'
import {
  buildNewApiEmbedSettings,
  createNewApiEmbedStorage,
  getNewApiEmbedContext,
  getPlaygroundDatabaseName,
  setNewApiEmbedScope,
  startNewApiEmbed,
} from './newApiEmbed'

const context = { parentOrigin: 'https://api.mhenwa.cc', nonce: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }
const config = { apiKey: 'sk-embed-test-only', baseUrl: 'https://api.mhenwa.cc/v1', userId: '42' }

function receive(data: unknown, origin = context.parentOrigin, source: MessageEventSource | null = window.parent) {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
})

describe('New API embedded configuration', () => {
  it('accepts only an explicitly enabled iframe with a trusted exact parent origin', () => {
    const query = `?newapi_embed=1&parent_origin=${encodeURIComponent(context.parentOrigin)}&embed_nonce=${context.nonce}`
    expect(getNewApiEmbedContext(query, true, '', false)).toEqual(context)
    expect(() => getNewApiEmbedContext(query, false, '', false)).toThrow()
    expect(() => getNewApiEmbedContext(query.replace('api.mhenwa.cc', 'api.mhenwa.cc.evil.test'), true, '', false)).toThrow()
    expect(() => getNewApiEmbedContext(query.replace(context.nonce, 'bad'), true, '', false)).toThrow()
    expect(() => getNewApiEmbedContext(query.replace('newapi_embed=1', 'newapi_embed=0'), true, '', false)).toThrow()
  })

  it('accepts configured HTTPS origins and allows loopback origins only in development', () => {
    const query = `?newapi_embed=1&parent_origin=${encodeURIComponent('https://gateway.example')}&embed_nonce=${context.nonce}`
    expect(getNewApiEmbedContext(query, true, 'https://gateway.example', false).parentOrigin).toBe('https://gateway.example')
    const local = query.replace(encodeURIComponent('https://gateway.example'), encodeURIComponent('http://127.0.0.1:3010'))
    expect(getNewApiEmbedContext(local, true, '', true).parentOrigin).toBe('http://127.0.0.1:3010')
    expect(() => getNewApiEmbedContext(local, true, 'http://127.0.0.1:3010', false)).toThrow()
  })

  it('waits for a validated configuration, applies it once and acknowledges only after completion', async () => {
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    let finish: (() => void) | undefined
    const apply = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const onError = vi.fn()
    const stop = startNewApiEmbed(context, apply, onError)
    expect(post).toHaveBeenCalledWith({ type: 'newapi-playground:ready', version: 1, nonce: context.nonce }, context.parentOrigin)
    const message = { type: 'newapi-playground:configure', version: 1, nonce: context.nonce, ...config }
    receive(message, 'https://evil.test')
    receive(message, context.parentOrigin, null)
    receive({ ...message, nonce: 'other' })
    receive({ ...message, baseUrl: 'https://evil.test/v1' })
    receive({ ...message, apiKey: 'key with spaces' })
    receive({ ...message, userId: '../42' })
    expect(apply).not.toHaveBeenCalled()
    receive(message)
    receive(message)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'newapi-playground:configured' }), expect.anything())
    finish?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(post).toHaveBeenCalledWith({ type: 'newapi-playground:configured', version: 1, nonce: context.nonce }, context.parentOrigin)
    receive(message)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
    stop()
  })

  it('handles hello, timeout and disposal without applying late messages', async () => {
    vi.useFakeTimers()
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const apply = vi.fn(async () => {})
    const onError = vi.fn()
    const stop = startNewApiEmbed(context, apply, onError)
    receive({ type: 'newapi-playground:hello', version: 1, nonce: context.nonce })
    expect(post).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15000)
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('超时'))
    receive({ type: 'newapi-playground:configure', version: 1, nonce: context.nonce, ...config })
    expect(apply).not.toHaveBeenCalled()
    stop()
  })

  it('allows the known Hong Kong console to use the configured primary API only', async () => {
    const hk = { ...context, parentOrigin: 'https://apihk.mhenwa.cc' }
    const query = `?newapi_embed=1&parent_origin=${encodeURIComponent(hk.parentOrigin)}&embed_nonce=${hk.nonce}`
    expect(getNewApiEmbedContext(query, true, '', false)).toEqual(hk)
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const apply = vi.fn(async () => {})
    const stop = startNewApiEmbed(hk, apply, vi.fn())
    const message = { type: 'newapi-playground:configure', version: 1, nonce: hk.nonce, ...config }
    receive({ ...message, baseUrl: 'https://other.mhenwa.cc/v1' }, hk.parentOrigin)
    expect(apply).not.toHaveBeenCalled()
    receive(message, hk.parentOrigin)
    await Promise.resolve()
    expect(apply).toHaveBeenCalledWith(config, expect.any(AbortSignal))
    stop()
  })

  it('aborts initialization on disposal and never acknowledges an unfinished configuration', async () => {
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    let signal: AbortSignal | undefined
    let finish: (() => void) | undefined
    const stop = startNewApiEmbed(context, (_config, currentSignal) => {
      signal = currentSignal
      return new Promise<void>((resolve) => { finish = resolve })
    }, vi.fn())
    receive({ type: 'newapi-playground:configure', version: 1, nonce: context.nonce, ...config })
    stop()
    expect(signal?.aborted).toBe(true)
    finish?.()
    await Promise.resolve()
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'newapi-playground:configured' }), expect.anything())
  })

  it('keeps embedded credentials out of browser storage and preserves standalone settings', () => {
    window.localStorage.setItem('gpt-image-playground', 'standalone-settings')
    const storage = createNewApiEmbedStorage(true)
    storage.setItem('gpt-image-playground', config.apiKey)
    expect(storage.getItem('gpt-image-playground')).toBeNull()
    expect(window.localStorage.getItem('gpt-image-playground')).toBe('standalone-settings')
    expect(createNewApiEmbedStorage(false)).toBe(window.localStorage)
  })

  it('isolates embedded account databases and leaves the standalone database unchanged', () => {
    window.history.replaceState(null, '', '/?newapi_embed=1')
    expect(() => getPlaygroundDatabaseName()).toThrow()
    setNewApiEmbedScope(context, '42')
    const first = getPlaygroundDatabaseName()
    setNewApiEmbedScope(context, '43')
    expect(getPlaygroundDatabaseName()).not.toBe(first)
    setNewApiEmbedScope(context, '42')
    expect(getPlaygroundDatabaseName()).toBe(first)
    window.history.replaceState(null, '', '/')
    expect(getPlaygroundDatabaseName()).toBe('gpt-image-playground')
  })

  it('activates a separate Images service while retaining existing profile values', () => {
    const previous = structuredClone(DEFAULT_SETTINGS)
    const settings = buildNewApiEmbedSettings(previous, config)
    expect(previous).toEqual(DEFAULT_SETTINGS)
    expect(settings.profiles.filter((profile) => profile.id !== settings.activeProfileId)).toEqual(previous.profiles)
    expect(getGalleryApiProfile(settings)).toMatchObject({
      name: 'playgroud/GPT生图站', apiKey: config.apiKey, baseUrl: config.baseUrl,
      apiMode: 'images', model: 'gpt-image-2', apiProxy: false,
      streamImages: false, responseFormatB64Json: true,
    })
    expect(getAgentTextApiProfile(settings)).toMatchObject({ apiKey: config.apiKey, model: 'gpt-6-sol', apiMode: 'responses' })
  })

  it('requests Base64 images without streaming by default in an embedded session', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), { headers: { 'Content-Type': 'application/json' } }))
    const settings = buildNewApiEmbedSettings(structuredClone(DEFAULT_SETTINGS), config)

    await callImageApi({ settings, prompt: 'test', params: { ...DEFAULT_PARAMS }, inputImageDataUrls: [] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${config.baseUrl}/images/generations`)
    const body = JSON.parse(String(init?.body))
    expect(body.response_format).toBe('b64_json')
    expect(body.stream).toBeUndefined()
    expect(body.partial_images).toBeUndefined()
  })
})
