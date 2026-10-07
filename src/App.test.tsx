// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initStore, useStore } from './store'
import { createDefaultOpenAIProfile, DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from './lib/apiProfiles'
import { setPresetConfig } from './lib/presetConfig'

vi.mock('./store', async (importOriginal) => ({
  ...await importOriginal<typeof import('./store')>(),
  initStore: vi.fn(async () => {}),
  restoreExplicitPresetConfig: vi.fn(async () => false),
}))
vi.mock('./lib/apiProfiles', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/apiProfiles')>(),
  hasDefaultPresetConfig: () => false,
}))
vi.mock('./hooks/useDockerApiUrlMigrationNotice', () => ({ useDockerApiUrlMigrationNotice: () => {} }))
vi.mock('./lib/clickSuppression', () => ({ useGlobalClickSuppression: () => {} }))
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
      expect(getActiveApiProfile(useStore.getState().settings).apiKey).toBe('sk-url-test-only')
      expect(window.location.search).toBe('')
    }
  })

  it('still prompts for a missing Key when initialization falls back after an error', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'active', baseUrl: 'https://example.com/v1', apiKey: '' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })
    useStore.setState({ settings, showSettings: false, settingsTabRequest: null, previousPresetConfig: null })
    window.localStorage.setItem('gpt-image-playground', JSON.stringify({ state: { settings } }))
    vi.mocked(initStore).mockRejectedValueOnce(new Error('test initialization failure'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const App = (await import('./App')).default

    await act(async () => root.render(<App />))

    expect(container.querySelector('[data-onboarding]')?.getAttribute('data-onboarding')).toBe('true')
    expect(useStore.getState().showSettings).toBe(true)
    expect(useStore.getState().settingsTabRequest).toBe('api')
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
})
