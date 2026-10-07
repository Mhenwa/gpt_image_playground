import { afterEach, describe, expect, it, vi } from 'vitest'
import presetJson from '../../deploy/gpt-image-config.mhenwa.json?raw'
import {
  createDefaultOpenAIProfile,
  DEFAULT_SETTINGS,
  getAgentImageApiProfile,
  getAgentTextApiProfile,
  getGalleryApiProfile,
  importCustomProviderSettingsFromJson,
  mergePresetImportedSettings,
  normalizeSettings,
} from './apiProfiles'
import { buildApiUrl } from './devProxy'

const config = importCustomProviderSettingsFromJson(
  presetJson,
  [],
  { deploymentConfig: true },
)

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('Mhenwa deployment presets', () => {
  it('imports both services with separate empty keys and retains the original default', () => {
    const result = mergePresetImportedSettings(DEFAULT_SETTINGS, config)
    expect(result.settings.profiles.map((profile) => profile.id)).toEqual(['mhenwa-images', 'mhenwa-chatgpt2api'])
    expect(result.settings.profiles.map((profile) => profile.apiKey)).toEqual(['', ''])
    expect(result.settings.profiles.filter((profile) => profile.isDefault).map((profile) => profile.id)).toEqual(['mhenwa-images'])
    expect(result.settings).toMatchObject({
      activeProfileId: 'mhenwa-images',
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: 'mhenwa-images',
      agentImageProfileId: 'mhenwa-images',
    })
    expect(config.profiles[0]).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.mhenwa.cc/v1',
      apiProxy: true,
      streamImages: true,
      usage: {
        gallery: { apiMode: 'images', model: 'gpt-image-2' },
        agent: { mode: 'hybrid', textModel: 'gpt-6-sol', imageModel: 'gpt-image-2' },
      },
    })
    expect(config.profiles[1]).toMatchObject({
      name: 'ChatGPT2API 图片服务',
      provider: 'openai',
      baseUrl: 'https://image2.mhenwa.cc/v1',
      apiKey: '',
      apiProxy: true,
      streamImages: true,
      apiMode: 'images',
      model: 'gpt-image-2',
      responseFormatB64Json: true,
      agentToolFormat: 'json',
      usage: {
        gallery: { apiMode: 'images', model: 'gpt-image-2' },
        agent: { mode: 'hybrid', textModel: 'gpt-5.6', imageModel: 'gpt-image-2' },
      },
    })
  })

  it('switches both request purposes to the second service and its fixed proxy', () => {
    vi.stubEnv('VITE_DOCKER_DEPLOYMENT', 'true')
    const merged = mergePresetImportedSettings(DEFAULT_SETTINGS, config).settings
    const settings = normalizeSettings({ ...merged, activeProfileId: 'mhenwa-chatgpt2api' })
    const gallery = getGalleryApiProfile(settings)
    const text = getAgentTextApiProfile(settings)
    const image = getAgentImageApiProfile(settings)
    expect(settings.agentApiConfigMode).toBe('hybrid')
    expect(gallery).toMatchObject({ id: 'mhenwa-chatgpt2api', apiMode: 'images', model: 'gpt-image-2', responseFormatB64Json: true, streamImages: true })
    expect(text).toMatchObject({ id: 'mhenwa-chatgpt2api', apiMode: 'responses', model: 'gpt-5.6', imageGenerationModel: 'gpt-image-2', agentToolFormat: 'json', streamImages: true })
    expect(image).toMatchObject({ id: 'mhenwa-chatgpt2api', apiMode: 'images', model: 'gpt-image-2', imageGenerationModel: 'gpt-image-2', streamImages: true })
    expect(buildApiUrl(gallery.baseUrl, 'models', null, gallery.apiProxy)).toBe('/api-chatgpt2api/models')
    expect(buildApiUrl(gallery.baseUrl, 'images/generations', null, gallery.apiProxy)).toBe('/api-chatgpt2api/images/generations')
    expect(buildApiUrl(text!.baseUrl, 'responses', null, text!.apiProxy)).toBe('/api-chatgpt2api/responses')
    expect(buildApiUrl(config.profiles[0].baseUrl, 'models', null, config.profiles[0].apiProxy)).toBe('/api-proxy/models')
    const first = normalizeSettings({ ...settings, activeProfileId: 'mhenwa-images' })
    expect(getAgentTextApiProfile(first)).toMatchObject({ id: 'mhenwa-images', model: 'gpt-6-sol', streamImages: true })
    expect(getAgentImageApiProfile(first)).toMatchObject({ id: 'mhenwa-images', model: 'gpt-image-2', streamImages: true })
  })

  it('updates the old preset defaults, keeps keys and customized models, and respects later streaming changes', () => {
    const oldJson = JSON.parse(presetJson)
    oldJson.profiles[0].usage.agent.textModel = 'gpt-5.6-sol'
    for (const profile of oldJson.profiles) profile.streamImages = false
    const oldConfig = importCustomProviderSettingsFromJson(JSON.stringify(oldJson), [], { deploymentConfig: true })
    const previous = mergePresetImportedSettings(DEFAULT_SETTINGS, oldConfig)
    const local = normalizeSettings({
      ...previous.settings,
      activeProfileId: 'mhenwa-chatgpt2api',
      profiles: previous.settings.profiles.map((profile) => ({ ...profile, apiKey: `${profile.id}-user-key` })),
    })
    const updated = mergePresetImportedSettings(local, config, { previousPresetConfig: previous.presetConfig })
    expect(updated.settings.activeProfileId).toBe('mhenwa-chatgpt2api')
    expect(updated.settings.profiles.map((profile) => profile.apiKey)).toEqual(['mhenwa-images-user-key', 'mhenwa-chatgpt2api-user-key'])
    expect(updated.settings.profiles.every((profile) => profile.streamImages)).toBe(true)
    const first = normalizeSettings({ ...updated.settings, activeProfileId: 'mhenwa-images' })
    expect(getAgentTextApiProfile(first)?.model).toBe('gpt-6-sol')
    expect(getAgentTextApiProfile(updated.settings)?.model).toBe('gpt-5.6')
    expect(updated.settings.profiles.every((profile) => profile.usage?.agent?.imageModel === 'gpt-image-2')).toBe(true)

    const custom = normalizeSettings({
      ...local,
      profiles: local.profiles.map((profile) => profile.id === 'mhenwa-images'
        ? { ...profile, usage: { ...profile.usage, agent: { mode: 'hybrid', textModel: 'custom-text', imageModel: 'gpt-image-2.5' } } }
        : profile),
    })
    const customized = mergePresetImportedSettings(custom, config, { previousPresetConfig: previous.presetConfig })
    expect(customized.settings.profiles[0].usage?.agent).toMatchObject({ textModel: 'custom-text', imageModel: 'gpt-image-2.5' })
    const disabled = normalizeSettings({
      ...updated.settings,
      profiles: updated.settings.profiles.map((profile) => ({ ...profile, streamImages: false })),
    })
    const repeated = mergePresetImportedSettings(disabled, config, { previousPresetConfig: updated.presetConfig })
    expect(repeated.settings).toEqual(disabled)
  })

  it('adds the second service to existing browsers without copying keys or losing local profiles', () => {
    const previous = mergePresetImportedSettings(DEFAULT_SETTINGS, { ...config, profiles: [config.profiles[0]] })
    const custom = createDefaultOpenAIProfile({ id: 'user-service', name: '我的服务', baseUrl: 'https://user.example/v1', apiKey: 'custom-user-key' })
    const local = normalizeSettings({
      ...previous.settings,
      profiles: [{ ...previous.settings.profiles[0], apiKey: 'first-user-key' }, custom],
    })
    const updated = mergePresetImportedSettings(local, config, { previousPresetConfig: previous.presetConfig })
    expect(updated.settings.activeProfileId).toBe('mhenwa-images')
    expect(updated.settings.profiles.map((profile) => [profile.id, profile.apiKey])).toEqual([
      ['mhenwa-images', 'first-user-key'],
      ['user-service', 'custom-user-key'],
      ['mhenwa-chatgpt2api', ''],
    ])
    expect(updated.settings.profiles[1]).toEqual(custom)
    expect(updated.settings.profiles.filter((profile) => profile.isDefault).map((profile) => profile.id)).toEqual(['mhenwa-images'])

    const selected = normalizeSettings({
      ...updated.settings,
      activeProfileId: 'mhenwa-chatgpt2api',
      profiles: updated.settings.profiles.map((profile) => profile.id === 'mhenwa-chatgpt2api' ? { ...profile, apiKey: 'second-user-key' } : profile),
    })
    const repeated = mergePresetImportedSettings(selected, config, { previousPresetConfig: updated.presetConfig })
    expect(repeated.settings).toEqual(selected)
    expect(repeated.settings.profiles).toHaveLength(3)
    expect(repeated.settings.profiles.map((profile) => profile.apiKey)).toEqual(['first-user-key', 'custom-user-key', 'second-user-key'])
  })

  it('upgrades the former native preset without losing keys or customized models', () => {
    const oldJson = JSON.parse(presetJson)
    delete oldJson.profiles[1].agentToolFormat
    oldJson.profiles[1].usage.agent.mode = 'native'
    const oldConfig = importCustomProviderSettingsFromJson(JSON.stringify(oldJson), [], { deploymentConfig: true })
    const previous = mergePresetImportedSettings(DEFAULT_SETTINGS, oldConfig)
    const local = normalizeSettings({
      ...previous.settings,
      activeProfileId: 'mhenwa-chatgpt2api',
      profiles: previous.settings.profiles.map((profile) => profile.id === 'mhenwa-chatgpt2api'
        ? { ...profile, apiKey: 'second-user-key', usage: { ...profile.usage, agent: { mode: 'native', textModel: 'custom-text-model', imageModel: 'gpt-image-2.5' } } }
        : { ...profile, apiKey: 'first-user-key' }),
    })
    const result = mergePresetImportedSettings(local, config, { previousPresetConfig: previous.presetConfig })
    expect(result.settings.activeProfileId).toBe('mhenwa-chatgpt2api')
    expect(result.settings.agentApiConfigMode).toBe('hybrid')
    expect(result.settings.profiles.map((profile) => profile.apiKey)).toEqual(['first-user-key', 'second-user-key'])
    expect(getAgentTextApiProfile(result.settings)).toMatchObject({ agentToolFormat: 'json', model: 'custom-text-model' })
    expect(getAgentImageApiProfile(result.settings)).toMatchObject({ apiMode: 'images', model: 'gpt-image-2.5' })
    expect(mergePresetImportedSettings(result.settings, config, { previousPresetConfig: result.presetConfig }).settings).toEqual(result.settings)
    const withoutSnapshot = mergePresetImportedSettings(local, config)
    expect(withoutSnapshot.settings.agentApiConfigMode).toBe('hybrid')
    expect(getAgentTextApiProfile(withoutSnapshot.settings)?.agentToolFormat).toBe('json')
  })

  it('rejects unsupported native mode for the JSON adapter while retaining off mode', () => {
    const merged = mergePresetImportedSettings(DEFAULT_SETTINGS, config).settings
    const profiles = merged.profiles.map((profile) => profile.id === 'mhenwa-chatgpt2api'
      ? { ...profile, usage: { ...profile.usage, agent: { ...profile.usage?.agent, mode: 'native' as const } } }
      : profile)
    const native = normalizeSettings({ ...merged, activeProfileId: 'mhenwa-chatgpt2api', profiles })
    expect(native.agentApiConfigMode).toBe('hybrid')
    expect(native.profiles[1].usage?.agent?.mode).toBe('hybrid')
    const off = normalizeSettings({ ...native, profiles: native.profiles.map((profile) => profile.id === 'mhenwa-chatgpt2api'
      ? { ...profile, usage: { ...profile.usage, agent: { ...profile.usage?.agent, mode: 'off' } } }
      : profile) })
    expect(off.agentApiConfigMode).toBe('off')
    const invalid = normalizeSettings({ ...merged, profiles: merged.profiles.map((profile) => ({ ...profile, agentToolFormat: 'unexpected' })) })
    expect(invalid.profiles.every((profile) => profile.agentToolFormat === undefined)).toBe(true)
  })
})
