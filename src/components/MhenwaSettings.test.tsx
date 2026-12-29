// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsModal from './SettingsModal'
import { useStore } from '../store'
import { createDefaultOpenAIProfile, DEFAULT_SETTINGS, getAgentImageApiProfile, getAgentTextApiProfile, getGalleryApiProfile, migrateSettingsToServiceConfig, normalizeSettings } from '../providers'
import { setPresetConfig } from '../lib/presetConfig'
import { copyTextToClipboard } from '../lib/clipboard'

vi.mock('../hooks/useModelCatalog', () => ({
  default: () => ({ models: ['gpt-image-2', 'gpt-image-2.5', 'gpt-5.6-sol', 'gpt-6.1-sol'], loading: false, error: '', refresh: vi.fn() }),
}))
vi.mock('./MarkdownRenderer', () => ({ default: () => null }))
vi.mock('../lib/clipboard', () => ({ copyTextToClipboard: vi.fn(async () => {}), getClipboardFailureMessage: vi.fn() }))

describe('unified API settings', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.mocked(copyTextToClipboard).mockClear()
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 20, y: 100, width: 280, height: 30, top: 100, left: 20, right: 300, bottom: 130, toJSON: () => ({}) })
    setPresetConfig({ customProviders: [], profiles: [] })
    const profile = createDefaultOpenAIProfile({
      id: 'shared', name: 'Shared API', baseUrl: 'https://example.com/v1', apiKey: 'test-only-key',
      usage: {
        gallery: { apiMode: 'images', model: 'gpt-image-2' },
        agent: { mode: 'hybrid', textModel: 'gpt-5.6-sol', imageModel: 'gpt-image-2.5' },
      },
    })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      showSettings: true, settingsTabRequest: 'api', reusedTaskApiProfileId: null,
      tasks: [], agentConversations: [], dismissedPresetProviderIds: [], appMode: 'gallery',
    })
    const dialogs = document.createElement('div')
    dialogs.id = 'app-dialogs'
    document.body.append(dialogs)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    act(() => root.render(<SettingsModal />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.getElementById('app-dialogs')?.remove()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  const clickTab = (label: string) => {
    const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) => el.textContent === label)!
    act(() => tab.click())
  }
  const selectModel = (label: string, model: string) => {
    act(() => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click())
    const option = [...document.querySelectorAll<HTMLButtonElement>('[data-model-picker] button')].find((el) => el.textContent?.trim() === model)!
    act(() => option.click())
  }
  const selectProvider = (currentLabel: string, provider: string) => {
    const trigger = [...document.querySelectorAll<HTMLSpanElement>('[role="tabpanel"] span')].find((el) => el.textContent === currentLabel)!.parentElement!
    act(() => trigger.click())
    act(() => document.querySelector<HTMLElement>(`[data-option-value="${provider}"]`)!.click())
  }

  it('shows one API entry with three purpose tabs and only one credentials form', () => {
    expect(document.querySelector('nav')?.textContent).toContain('API 配置')
    expect(document.querySelector('nav')?.textContent).not.toContain('Agent 配置')
    expect([...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent)).toEqual(['全局配置', '画廊配置', 'Agent 配置'])
    expect(document.querySelectorAll('input[aria-label="API Key"]')).toHaveLength(1)
    expect(document.querySelector('input[aria-label="API URL"]')).not.toBeNull()
    clickTab('画廊配置')
    expect(document.querySelector('input[aria-label="API Key"]')).toBeNull()
    expect(document.querySelector('button[aria-label="选择画廊生图模型"]')?.textContent).toContain('gpt-image-2')
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')).toBeNull()
  })

  it('shows only the API Key and onboarding actions before advanced options are expanded', () => {
    act(() => root.render(<SettingsModal onboarding />))

    expect(document.querySelector('[role="tabpanel"]')?.getAttribute('aria-label')).toBe('全局配置')
    expect(document.querySelector('nav')).toBeNull()
    expect(document.querySelector('[role="tablist"]')).toBeNull()
    expect(document.body.textContent).not.toContain('当前配置')
    expect(document.querySelectorAll('input')).toHaveLength(1)
    expect(document.querySelector('button[aria-label="API Key 高级选项"]')).toBeNull()
    expect([...document.querySelectorAll('button')].filter((el) => el.textContent?.trim() === '高级选项')).toHaveLength(1)
    expect(document.querySelector('input[aria-label="API Key"]')).not.toBeNull()
    expect(document.querySelector('input[aria-label="API URL"]')).toBeNull()
    expect(document.querySelector('button[aria-label="API 代理"]')).toBeNull()
    expect(document.querySelector('button[aria-label="Codex CLI 兼容模式"]')).toBeNull()
    expect(document.querySelector('button[aria-label="流式传输"]')).toBeNull()
    expect(document.body.textContent).not.toContain('服务商类型')
    expect(document.body.textContent).not.toContain('请求超时 (秒)')
    expect([...document.querySelectorAll('button')].map((el) => el.textContent?.trim())).toEqual(expect.arrayContaining(['高级选项', '保存并开始', '稍后设置']))
    expect(document.querySelector('a[href="https://docs.mhenwa.cc/image-playground-intro/"]')?.textContent).toBe('详细配置查看手册')
  })

  it('reveals all global settings in advanced onboarding options and can collapse them again', () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    act(() => root.render(<SettingsModal onboarding />))
    const advanced = document.querySelector<HTMLButtonElement>('button[aria-controls="api-connection-advanced"]')!
    expect(advanced.getAttribute('aria-expanded')).toBe('false')

    act(() => advanced.click())
    expect(advanced.getAttribute('aria-expanded')).toBe('true')
    expect(advanced.textContent).toBe('高级选项')
    expect(document.body.textContent).toContain('配置名称')
    expect(document.body.textContent).toContain('服务商类型')
    expect(document.querySelector('input[aria-label="API URL"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="API 代理"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="Codex CLI 兼容模式"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="流式传输"]')).not.toBeNull()
    expect(document.body.textContent).toContain('请求超时 (秒)')
    expect(document.querySelector('input[type="number"]')).not.toBeNull()
    expect(document.querySelectorAll('input[aria-label="API Key"]')).toHaveLength(1)
    expect(document.querySelectorAll('input[aria-label="生图 API Key"]')).toHaveLength(1)
    expect(document.querySelectorAll('input[aria-label="对话 API Key"]')).toHaveLength(1)
    expect(document.querySelector('#api-connection-advanced input[aria-label="生图 API Key"]')).not.toBeNull()
    expect([...document.querySelectorAll('button')].filter((el) => el.textContent?.trim() === '高级选项')).toHaveLength(1)

    act(() => advanced.click())
    expect(advanced.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelectorAll('input')).toHaveLength(1)
    expect(document.querySelector('input[aria-label="API URL"]')).toBeNull()
    expect(document.querySelector('button[aria-label="API 代理"]')).toBeNull()
    expect(document.querySelector('button[aria-label="Codex CLI 兼容模式"]')).toBeNull()
    expect(document.querySelector('button[aria-label="流式传输"]')).toBeNull()
    expect(document.querySelector('input[aria-label="生图 API Key"]')).toBeNull()
    expect(document.querySelector('input[aria-label="对话 API Key"]')).toBeNull()
  })

  it('saves an onboarding API Key without requiring blur and closes the modal', () => {
    const onClose = vi.fn()
    act(() => useStore.setState({ showSettings: false }))
    const settings = useStore.getState().settings
    act(() => useStore.setState({
      settings: normalizeSettings({ ...settings, profiles: settings.profiles.map((profile) => ({ ...profile, apiKey: '' })) }),
      showSettings: true,
    }))
    act(() => root.render(<SettingsModal onboarding onOnboardingClose={onClose} />))
    const input = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!
    expect(input.value).toBe('')

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'onboarding-test-key')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === '保存并开始')!
    act(() => save.click())

    expect(useStore.getState().settings.profiles[0]).toMatchObject({ baseUrl: 'https://example.com/v1', apiKey: 'onboarding-test-key' })
    expect(getGalleryApiProfile(useStore.getState().settings).apiKey).toBe('onboarding-test-key')
    expect(getAgentTextApiProfile(useStore.getState().settings)?.apiKey).toBe('onboarding-test-key')
    const saved = JSON.parse(window.localStorage.getItem('gpt-image-playground')!)
    expect(saved.state.settings.profiles[0].apiKey).toBe('onboarding-test-key')
    expect(useStore.getState().showSettings).toBe(false)
    expect(onClose).toHaveBeenCalledOnce()
    expect(document.querySelector('input[aria-label="API Key"]')).toBeNull()
  })

  it('expands a borderless purpose-key form, masks values and saves both without a common key', () => {
    act(() => useStore.setState({ showSettings: false }))
    const settings = useStore.getState().settings
    act(() => useStore.setState({ settings: normalizeSettings({ ...settings, profiles: settings.profiles.map((profile) => ({ ...profile, apiKey: '' })) }), showSettings: true, appMode: 'agent' }))
    act(() => root.render(<SettingsModal onboarding />))
    const advanced = document.querySelector<HTMLButtonElement>('button[aria-controls="api-connection-advanced"]')!
    expect(advanced.className).not.toContain('border')
    expect(advanced.className).toContain('font-normal')
    expect(advanced.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('input[aria-label="生图 API Key"]')).toBeNull()
    act(() => advanced.click())
    const image = document.querySelector<HTMLInputElement>('input[aria-label="生图 API Key"]')!
    const text = document.querySelector<HTMLInputElement>('input[aria-label="对话 API Key"]')!
    expect(image.type).toBe('password')
    expect(text.type).toBe('password')
    for (const [input, value] of [[image, 'image-only-key'], [text, 'text-only-key']] as const) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const common = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!
    expect(common.disabled).toBe(true)
    expect(common.type).toBe('text')
    expect(common.value).toBe('已在高级选项中单独设置生图与对话API')
    expect(document.querySelector('button[aria-label="显示 API Key"]')).toBeNull()
    act(() => advanced.click())
    expect(common.disabled).toBe(true)
    expect(document.querySelector('input[aria-label="生图 API Key"]')).toBeNull()
    act(() => advanced.click())
    const reopenedImage = document.querySelector<HTMLInputElement>('input[aria-label="生图 API Key"]')!
    const reopenedText = document.querySelector<HTMLInputElement>('input[aria-label="对话 API Key"]')!
    expect(reopenedImage.value).toBe('image-only-key')
    expect(reopenedText.value).toBe('text-only-key')
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="显示生图 API Key"]')!.click())
    expect(reopenedImage.type).toBe('text')
    expect(reopenedText.type).toBe('password')
    const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === '保存并开始')!
    expect(save.disabled).toBe(false)
    act(() => save.click())
    expect(useStore.getState().settings.profiles[0]).toMatchObject({ apiKey: '', imageApiKey: 'image-only-key', textApiKey: 'text-only-key' })
    expect(getGalleryApiProfile(useStore.getState().settings).apiKey).toBe('image-only-key')
    expect(getAgentTextApiProfile(useStore.getState().settings)?.apiKey).toBe('text-only-key')
    act(() => useStore.setState({ showSettings: true }))
    expect(document.querySelector<HTMLButtonElement>('button[aria-controls="api-connection-advanced"]')?.getAttribute('aria-expanded')).toBe('false')
    act(() => document.querySelector<HTMLButtonElement>('button[aria-controls="api-connection-advanced"]')!.click())
    expect(document.querySelector<HTMLInputElement>('input[aria-label="生图 API Key"]')?.type).toBe('password')
  })

  it('locks the common Key only when both purpose Keys are filled and restores its saved value when one is cleared', () => {
    const common = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="API Key 高级选项"]')!.click())
    const image = document.querySelector<HTMLInputElement>('input[aria-label="生图 API Key"]')!
    const text = document.querySelector<HTMLInputElement>('input[aria-label="对话 API Key"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(image, 'image-only-key')
      image.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(common.disabled).toBe(false)
    expect(common.value).toBe('test-only-key')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(text, 'text-only-key')
      text.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(common.disabled).toBe(true)
    expect(common.value).toBe('已在高级选项中单独设置生图与对话API')
    act(() => common.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(useStore.getState().settings.profiles[0].apiKey).toBe('test-only-key')
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="API Key 高级选项"]')!.click())
    expect(common.disabled).toBe(true)
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="API Key 高级选项"]')!.click())
    const restoredText = document.querySelector<HTMLInputElement>('input[aria-label="对话 API Key"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(restoredText, '   ')
      restoredText.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(common.disabled).toBe(false)
    expect(common.type).toBe('password')
    expect(common.value).toBe('test-only-key')
    expect(document.querySelector('button[aria-label="显示 API Key"]')).not.toBeNull()
  })

  it('allows postponing onboarding setup', () => {
    const onClose = vi.fn()
    act(() => root.render(<SettingsModal onboarding onOnboardingClose={onClose} />))
    const later = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === '稍后设置')!
    act(() => later.click())

    expect(useStore.getState().showSettings).toBe(false)
    expect(onClose).toHaveBeenCalledOnce()
    expect(document.querySelector('input[aria-label="API Key"]')).toBeNull()
  })

  it('switches onboarding services in advanced options and keeps their Keys separate', () => {
    act(() => root.render(null))
    const first = useStore.getState().settings.profiles[0]
    const second = createDefaultOpenAIProfile({ id: 'mhenwa-chatgpt2api', name: 'ChatGPT2API 图片服务', baseUrl: 'https://image2.mhenwa.cc/v1', apiKey: '' })
    act(() => useStore.setState({ settings: normalizeSettings({ ...useStore.getState().settings, profiles: [first, second] }) }))
    act(() => root.render(<SettingsModal onboarding />))
    expect(document.querySelector('select[aria-label="API 服务"]')).toBeNull()
    const advanced = document.querySelector<HTMLButtonElement>('button[aria-controls="api-connection-advanced"]')!
    act(() => advanced.click())
    const services = document.querySelector<HTMLSelectElement>('select[aria-label="API 服务"]')!
    expect([...services.options].map((option) => option.value)).toEqual([first.id, second.id])
    act(() => {
      services.value = second.id
      services.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const input = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!
    expect(input.value).toBe('')
    expect(document.querySelector<HTMLInputElement>('input[aria-label="API URL"]')?.value).toBe(second.baseUrl)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'chatgpt2api-test-key')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === '保存并开始')!
    act(() => save.click())
    const settings = useStore.getState().settings
    expect(settings.activeProfileId).toBe(second.id)
    expect(settings.profiles.find((profile) => profile.id === first.id)?.apiKey).toBe(first.apiKey)
    expect(settings.profiles.find((profile) => profile.id === second.id)?.apiKey).toBe('chatgpt2api-test-key')
    expect(getGalleryApiProfile(settings)).toMatchObject({ baseUrl: second.baseUrl, apiKey: 'chatgpt2api-test-key' })
  })

  it('returns to global settings when onboarding starts from the Agent tab', () => {
    clickTab('Agent 配置')
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')).not.toBeNull()

    act(() => root.render(<SettingsModal onboarding />))
    expect(document.querySelector('[role="tabpanel"]')?.getAttribute('aria-label')).toBe('全局配置')
    expect(document.querySelector('input[aria-label="API Key"]')).not.toBeNull()
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')).toBeNull()
    expect(document.querySelector('[role="tablist"]')).toBeNull()
  })

  it('changing gallery models does not change either Agent model or credentials', () => {
    clickTab('画廊配置')
    selectModel('选择画廊生图模型', 'gpt-image-2.5')
    const settings = useStore.getState().settings
    expect(getGalleryApiProfile(settings)).toMatchObject({ apiMode: 'images', model: 'gpt-image-2.5', apiKey: 'test-only-key' })
    expect(getAgentTextApiProfile(settings)).toMatchObject({ apiMode: 'responses', model: 'gpt-5.6-sol', apiKey: 'test-only-key' })
    expect(getAgentImageApiProfile(settings)?.model).toBe('gpt-image-2.5')
    expect(settings.profiles).toHaveLength(1)
  })

  it('Agent model selections are independent and reasoning is present even with Images gallery', () => {
    clickTab('Agent 配置')
    expect(document.querySelector('[role="tabpanel"]')?.textContent).toContain('推理强度')
    expect(document.querySelector('button[aria-label="网络搜索"]')).not.toBeNull()
    selectModel('选择 Agent 对话模型', 'gpt-6.1-sol')
    selectModel('选择 Agent 生图模型', 'gpt-image-2')
    const settings = useStore.getState().settings
    expect(settings.agentApiConfigMode).toBe('hybrid')
    expect(getAgentTextApiProfile(settings)?.model).toBe('gpt-6.1-sol')
    expect(getAgentImageApiProfile(settings)).toMatchObject({ apiMode: 'images', model: 'gpt-image-2' })
    expect(getGalleryApiProfile(settings)?.model).toBe('gpt-image-2')
    expect(settings.profiles[0].usage?.agent?.imageModel).toBe('gpt-image-2')
  })

  it('maps legacy Agent settings requests into the API Agent subtab', () => {
    act(() => useStore.setState({ settingsTabRequest: 'agent' }))
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Agent 配置')
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')).not.toBeNull()
    expect([...document.querySelectorAll('nav button')].some((el) => el.textContent?.trim() === 'Agent 配置')).toBe(false)
  })

  it('disabling Agent preserves the gallery and can reopen the same purpose tab', () => {
    clickTab('Agent 配置')
    const modeButton = [...document.querySelectorAll<HTMLSpanElement>('[role="tabpanel"] span')].find((el) => el.textContent === '混合模式')!.parentElement!
    act(() => modeButton.click())
    act(() => document.querySelector<HTMLElement>('[data-option-value="off"]')!.click())
    expect(useStore.getState().settings.agentApiConfigMode).toBe('off')
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="选择 Agent 对话模型"]')!.disabled).toBe(true)
    clickTab('画廊配置')
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="选择画廊生图模型"]')!.disabled).toBe(false)
    expect(getGalleryApiProfile(useStore.getState().settings).apiMode).toBe('images')
    act(() => useStore.setState({ showSettings: false }))
    act(() => useStore.setState({ showSettings: true, settingsTabRequest: 'agent' }))
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="选择 Agent 对话模型"]')!.disabled).toBe(true)
  })

  it('creates a new service with Images gallery and hybrid Agent defaults', () => {
    act(() => document.querySelector<HTMLButtonElement>('button[title="Shared API"]')!.click())
    const add = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.includes('创建新配置'))!
    act(() => add.click())
    const settings = useStore.getState().settings
    const active = settings.profiles.find((profile) => profile.id === settings.activeProfileId)!
    expect(settings.profiles).toHaveLength(2)
    expect(active.usage?.gallery?.apiMode).toBe('images')
    expect(active.usage?.agent?.mode).toBe('hybrid')
    expect(document.querySelector('input[aria-label="API Key"]')).not.toBeNull()
  })

  it('preserves old Responses text and Images model choices when opening the unified settings', () => {
    const image = createDefaultOpenAIProfile({ id: 'old-image', name: 'Old Images', baseUrl: 'https://same.example/v1', apiKey: 'same-test-key', model: 'gpt-image-2' })
    const text = createDefaultOpenAIProfile({ id: 'old-response', name: 'Old Response', baseUrl: 'https://same.example/v1', apiKey: 'same-test-key', apiMode: 'responses', model: 'gpt-5.6-terra', imageGenerationModel: 'gpt-image-2.5' })
    act(() => useStore.setState({ showSettings: false }))
    act(() => useStore.setState({
      settings: migrateSettingsToServiceConfig({ ...DEFAULT_SETTINGS, profiles: [image, text], activeProfileId: text.id, agentApiConfigMode: 'hybrid', agentTextProfileId: text.id, agentImageProfileId: image.id }),
      showSettings: true, settingsTabRequest: 'agent',
    }))
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')?.textContent).toContain('gpt-5.6-terra')
    expect(document.querySelector('button[aria-label="选择 Agent 生图模型"]')?.textContent).toContain('gpt-image-2')
    clickTab('画廊配置')
    expect(document.querySelector('button[aria-label="选择画廊生图模型"]')?.textContent).toContain('gpt-image-2.5')
  })

  it('changing and restoring provider types keeps each provider model compatible', () => {
    selectProvider('OpenAI 兼容接口', 'fal')
    const active = useStore.getState().settings.profiles[0]
    expect(active.provider).toBe('fal')
    expect(active.model).toContain('openai/gpt-image')
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')).toBeNull()
    expect(document.querySelector('[role="tablist"]')).toBeNull()
    const provider = [...document.querySelectorAll<HTMLSpanElement>('span')].find((el) => el.textContent === 'fal.ai' && el.parentElement?.classList.contains('cursor-pointer'))
    const trigger = provider?.parentElement ?? [...document.querySelectorAll<HTMLElement>('.cursor-pointer')].find((el) => el.textContent === 'fal.ai')!
    act(() => trigger.click())
    act(() => document.querySelector<HTMLElement>('[data-option-value="openai"]')!.click())
    clickTab('Agent 配置')
    expect(document.querySelector('button[aria-label="选择 Agent 对话模型"]')?.textContent).toContain('gpt-5.6-sol')
    expect(document.querySelector('button[aria-label="选择 Agent 生图模型"]')?.textContent).toContain('gpt-image-2.5')
    clickTab('画廊配置')
    expect(document.querySelector('button[aria-label="选择画廊生图模型"]')?.textContent).toContain('gpt-image-2')
  })

  it('shares the effective gallery model instead of the stale legacy profile fields', async () => {
    clickTab('画廊配置')
    selectModel('选择画廊生图模型', 'gpt-image-2.5')
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="复制导入配置「Shared API」的 URL"]')!.click())
    expect(document.body.textContent).toContain('不包含 Agent 用途配置')
    const includeKey = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === '包含 API Key')!
    await act(async () => includeKey.click())
    const url = new URL(vi.mocked(copyTextToClipboard).mock.calls[0][0])
    expect(url.searchParams.get('apiMode')).toBe('images')
    expect(url.searchParams.get('model')).toBe('gpt-image-2.5')
    expect(url.searchParams.get('apiKey')).toBe('test-only-key')
  })
})
