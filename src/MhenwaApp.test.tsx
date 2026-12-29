// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initStore, useStore } from './store'
import { createDefaultOpenAIProfile, DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from './providers'
import { setPresetConfig } from './lib/presetConfig'
import { createJSONStorage } from 'zustand/middleware'
import { createNewApiEmbedStorage } from './lib/newApiEmbed'

vi.mock('./store', async (importOriginal) => ({
  ...await importOriginal<typeof import('./store')>(),
  initStore: vi.fn(async () => {}),
  restoreExplicitPresetConfig: vi.fn(async () => false),
}))
vi.mock('./components/Header', () => ({ default: () => null }))
vi.mock('./components/SearchBar', () => ({ default: () => null }))
vi.mock('./components/TaskGrid', () => ({ default: () => null }))
vi.mock('./components/AgentWorkspace', () => ({ default: () => null }))
vi.mock('./components/InputBar', () => ({ default: () => null }))
vi.mock('./components/DetailModal', () => ({ default: () => null }))
vi.mock('./components/Lightbox', () => ({ default: () => null }))
vi.mock('./components/SettingsModal', () => ({
  default: ({ onboarding }: { onboarding: boolean }) => <div data-onboarding={String(onboarding)} />,
}))
vi.mock('./components/ConfirmDialog', () => ({ default: () => null }))
vi.mock('./components/Toast', () => ({ default: () => null }))
vi.mock('./components/MaskEditorModal', () => ({ default: () => null }))
vi.mock('./components/ImageContextMenu', () => ({ default: () => null }))
vi.mock('./components/SupportPromptModal', () => ({ default: () => null }))
vi.mock('./components/FavoriteCollections', () => ({
  FavoriteCollectionPickerModal: () => null,
  FavoriteCollectionsView: () => null,
  ManageCollectionsModal: () => null,
}))

describe('API Key setup on app startup', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.resetModules()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('fetch', async () => Response.json([]))
    useStore.setState({ confirmDialog: null, showSettings: false, settingsTabRequest: null, settings: DEFAULT_SETTINGS })
    vi.mocked(initStore).mockReset().mockResolvedValue(undefined)
    setPresetConfig(null)
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    useStore.persist.setOptions({ storage: createJSONStorage(() => window.localStorage) })
    container.remove()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    { name: 'a saved API URL without a Key', apiKey: '', inactiveKey: '', search: '', expected: true },
    { name: 'a whitespace-only Key', apiKey: '   ', inactiveKey: '', search: '', expected: true },
    { name: 'a Key saved only on an inactive profile', apiKey: '', inactiveKey: 'sk-inactive-test-only', search: '', expected: true },
    { name: 'a saved active API Key', apiKey: 'sk-active-test-only', inactiveKey: '', search: '', expected: false },
    { name: 'an API Key imported from the URL', apiKey: '', inactiveKey: '', search: '?apiKey=sk-url-test-only', expected: false },
  ])('handles $name', async ({ apiKey, inactiveKey, search, expected }) => {
    const profile = createDefaultOpenAIProfile({ id: 'active', baseUrl: 'https://example.com/v1', apiKey })
    const inactive = createDefaultOpenAIProfile({ id: 'inactive', baseUrl: 'https://other.example.com/v1', apiKey: inactiveKey })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile, inactive], activeProfileId: profile.id })
    useStore.setState({
      settings, showSettings: false, settingsTabRequest: null, previousPresetConfig: null,
      dismissedPresetProfileIds: [], dismissedPresetProviderIds: [], appMode: 'gallery',
    })
    // 已有持久化配置也必须按当前活动 Key 决定是否提示。
    window.localStorage.setItem('gpt-image-playground', JSON.stringify({ state: { settings } }))
    window.history.replaceState(null, '', `/${search}`)
    const App = (await import('./App')).default

    await act(async () => root.render(<App />))

    expect(container.querySelector('[data-onboarding]')?.getAttribute('data-onboarding')).toBe(String(expected))
    expect(useStore.getState().showSettings).toBe(expected)
    if (expected) expect(useStore.getState().settingsTabRequest).toBe('api')
    if (search) {
      expect(getActiveApiProfile(useStore.getState().settings).apiKey).toBe('')
      expect(useStore.getState().confirmDialog).toBeTruthy()
      await act(async () => { await useStore.getState().confirmDialog?.action?.() })
      expect(getActiveApiProfile(useStore.getState().settings).apiKey).toBe('sk-url-test-only')
      expect(window.location.search).toBe('')
    }
  })

  it('reports failed initialization before prompting for a key', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'active', baseUrl: 'https://example.com/v1', apiKey: '' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })
    useStore.setState({ settings, showSettings: false, settingsTabRequest: null, previousPresetConfig: null })
    window.localStorage.setItem('gpt-image-playground', JSON.stringify({ state: { settings } }))
    vi.mocked(initStore).mockRejectedValueOnce(new Error('test initialization failure'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const App = (await import('./App')).default

    await act(async () => root.render(<App />))
    expect(useStore.getState().confirmDialog?.icon).toBe('error')
    expect(useStore.getState().showSettings).toBe(false)
  })

  it.each([
    { mode: 'gallery', imageApiKey: 'image-key', textApiKey: '', expected: false },
    { mode: 'agent', imageApiKey: 'image-key', textApiKey: 'text-key', expected: false },
    { mode: 'agent', imageApiKey: 'image-key', textApiKey: '', expected: true },
  ] as const)('checks the effective purpose keys on startup in $mode mode ($expected)', async ({ mode, imageApiKey, textApiKey, expected }) => {
    const profile = createDefaultOpenAIProfile({
      id: 'split', baseUrl: 'https://example.com/v1', apiKey: '', imageApiKey, textApiKey,
      usage: { gallery: { apiMode: 'images', model: 'gpt-image-2' }, agent: { mode: 'hybrid', textModel: 'chat-model', imageModel: 'gpt-image-2' } },
    })
    const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    useStore.setState({ settings, appMode: mode, showSettings: false, settingsTabRequest: null, previousPresetConfig: null })
    const App = (await import('./App')).default

    await act(async () => root.render(<App />))

    expect(container.querySelector('[data-onboarding]')?.getAttribute('data-onboarding')).toBe(String(expected))
    expect(useStore.getState().showSettings).toBe(expected)
  })

  it('keeps the embedded application hidden until the parent configures it and clears the in-memory Key on unmount', async () => {
    const parent = { postMessage: vi.fn() }
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window)
    const nonce = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    window.history.replaceState(null, '', `/?newapi_embed=1&parent_origin=https%3A%2F%2Fapi.mhenwa.cc&embed_nonce=${nonce}`)
    // 本文件在独立站 URL 下提前导入了 store，因此显式模拟 iframe 启动时选用的 storage。
    useStore.persist.setOptions({ storage: createJSONStorage(() => createNewApiEmbedStorage(true)) })
    window.localStorage.setItem('gpt-image-playground', 'standalone-settings')
    useStore.setState({ settings: normalizeSettings(DEFAULT_SETTINGS), showSettings: true })
    const App = (await import('./App')).default

    await act(async () => root.render(<App />))
    expect(container.querySelector('[role="status"]')?.textContent).toContain('正在连接中转站')
    expect(container.querySelector('[data-onboarding]')).toBeNull()
    expect(initStore).not.toHaveBeenCalled()
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'newapi-playground:ready', version: 1, nonce }, 'https://api.mhenwa.cc')

    await act(async () => window.dispatchEvent(new MessageEvent('message', {
      origin: 'https://api.mhenwa.cc', source: parent as unknown as Window,
      data: { type: 'newapi-playground:configure', version: 1, nonce, apiKey: 'sk-iframe-only-test', baseUrl: 'https://api.mhenwa.cc/v1', userId: '42' },
    })))
    expect(initStore).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-onboarding]')?.getAttribute('data-onboarding')).toBe('false')
    expect(getActiveApiProfile(useStore.getState().settings)).toMatchObject({ name: 'playgroud/GPT生图站', apiKey: 'sk-iframe-only-test', apiProxy: false, streamImages: false, responseFormatB64Json: true })
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'newapi-playground:configured', version: 1, nonce }, 'https://api.mhenwa.cc')
    expect(window.localStorage.getItem('gpt-image-playground')).toBe('standalone-settings')
    await act(async () => root.render(null))
    expect(useStore.getState().settings.profiles.every((profile) => !profile.apiKey)).toBe(true)
  })

  it('does not load stored data or show the application for an untrusted embedded parent', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window)
    window.history.replaceState(null, '', '/?newapi_embed=1&parent_origin=https%3A%2F%2Fevil.test&embed_nonce=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    const App = (await import('./App')).default
    await act(async () => root.render(<App />))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('允许的内嵌来源')
    expect(container.querySelector('[data-onboarding]')).toBeNull()
    expect(initStore).not.toHaveBeenCalled()
  })
})
