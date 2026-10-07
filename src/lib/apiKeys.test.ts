import { describe, expect, it } from 'vitest'
import { createDefaultOpenAIProfile, getAgentImageApiProfile, getAgentTextApiProfile, getGalleryApiProfile, importCustomProviderSettingsFromJson, mergePresetImportedSettings, normalizeApiProfile, normalizeSettings, switchApiProfileProvider } from './apiProfiles'

const profile = createDefaultOpenAIProfile({
  id: 'split', apiKey: 'common-key', imageApiKey: 'image-key', textApiKey: 'text-key',
  usage: { gallery: { apiMode: 'images', model: 'image-model' }, agent: { mode: 'hybrid', textModel: 'text-model', imageModel: 'image-model' } },
})

describe('purpose API keys', () => {
  it('routes each purpose and falls back independently while preserving stored credentials', () => {
    const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    expect(getGalleryApiProfile(settings).apiKey).toBe('image-key')
    expect(getAgentImageApiProfile(settings)?.apiKey).toBe('image-key')
    expect(getAgentTextApiProfile(settings)?.apiKey).toBe('text-key')
    const fallback = normalizeSettings({ profiles: [{ ...profile, imageApiKey: '   ', textApiKey: '   ' }] })
    expect(getGalleryApiProfile(fallback).apiKey).toBe('common-key')
    expect(getAgentTextApiProfile(fallback)?.apiKey).toBe('common-key')
    expect(settings.profiles[0]).toMatchObject({ apiKey: 'common-key', imageApiKey: 'image-key', textApiKey: 'text-key' })
    expect(normalizeApiProfile({ imageApiKey: 123, textApiKey: false })).toMatchObject({ imageApiKey: undefined, textApiKey: undefined })
    expect(normalizeApiProfile({ imageApiKey: ' image ', textApiKey: ' text ' })).toMatchObject({ imageApiKey: 'image', textApiKey: 'text' })
  })

  it('uses one text credential for native Agent requests and the image credential for Responses gallery', () => {
    const native = normalizeSettings({ profiles: [{ ...profile, usage: { gallery: { apiMode: 'responses', model: 'image-model' }, agent: { ...profile.usage?.agent, mode: 'native' } } }] })
    expect(getGalleryApiProfile(native).apiKey).toBe('image-key')
    expect(getAgentTextApiProfile(native)?.apiKey).toBe('text-key')
    expect(getAgentImageApiProfile(native)?.apiKey).toBe('text-key')
  })

  it('preserves purpose keys across JSON import, provider changes and locked preset updates', () => {
    const imported = importCustomProviderSettingsFromJson(JSON.stringify({ profiles: [profile] }))
    expect(imported.profiles[0]).toMatchObject({ imageApiKey: 'image-key', textApiKey: 'text-key' })
    expect(switchApiProfileProvider(switchApiProfileProvider(profile, 'fal'), 'openai')).toMatchObject({ imageApiKey: 'image-key', textApiKey: 'text-key' })
    const current = normalizeSettings({ profiles: [profile] })
    const source = { profiles: [{ ...profile, apiKey: '', imageApiKey: '', textApiKey: '' }], customProviders: [] }
    expect(mergePresetImportedSettings(current, source, { lockPresetParams: true }).settings.profiles[0]).toMatchObject({ apiKey: 'common-key', imageApiKey: 'image-key', textApiKey: 'text-key' })
  })

  it('does not replace a starter profile containing a purpose key and routes legacy profiles by purpose', () => {
    const current = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ apiKey: '', imageApiKey: 'image-key' })] })
    expect(mergePresetImportedSettings(current, { profiles: [profile], customProviders: [] }).settings.profiles).toHaveLength(2)
    const legacy = normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'images', imageApiKey: 'first-key' }), createDefaultOpenAIProfile({ id: 'text', apiMode: 'responses', textApiKey: 'second-key' })],
      activeProfileId: 'images', agentApiConfigMode: 'hybrid', agentTextProfileId: 'text', agentImageProfileId: 'images',
    })
    expect(getGalleryApiProfile(legacy).apiKey).toBe('first-key')
    expect(getAgentImageApiProfile(legacy)?.apiKey).toBe('first-key')
    expect(getAgentTextApiProfile(legacy)?.apiKey).toBe('second-key')
  })
})
