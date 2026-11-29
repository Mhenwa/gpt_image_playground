import { useEffect, useState, type CSSProperties } from 'react'
import { initStore, restoreExplicitPresetConfig, useStore } from './store'
import { buildSettingsFromUrlParams, clearUrlSettingParams, getExplicitUrlSettingsIds, hasUrlSettingParams } from './lib/urlSettings'
import { createDefaultOpenAIProfile, getAgentImageApiProfile, getAgentTextApiProfile, getGalleryApiProfile, hasDefaultPresetConfig, isAgentTextApiProfile, migrateSettingsToServiceConfig, normalizeSettings } from './lib/apiProfiles'
import { getCustomProviderConfigUrl, hasEmbeddedDefaultConfig, loadCustomProviderSettingsFromUrl, loadEmbeddedDefaultConfig } from './lib/customProviderConfigUrl'
import { getDefaultPresetProfileId, getPresetProfileIds, isPresetConfigOnlyEnabled, setPresetConfig } from './lib/presetConfig'
import { useDockerApiUrlMigrationNotice } from './hooks/useDockerApiUrlMigrationNotice'
import type { AppSettings } from './types'
import Header from './components/Header'
import SearchBar from './components/SearchBar'
import TaskGrid from './components/TaskGrid'
import AgentWorkspace from './components/AgentWorkspace'
import InputBar from './components/InputBar'
import DetailModal from './components/DetailModal'
import Lightbox from './components/Lightbox'
import SettingsModal from './components/SettingsModal'
import ConfirmDialog from './components/ConfirmDialog'
import Toast from './components/Toast'
import MaskEditorModal from './components/MaskEditorModal'
import ImageContextMenu from './components/ImageContextMenu'
import SupportPromptModal from './components/SupportPromptModal'
import { FavoriteCollectionPickerModal, FavoriteCollectionsView, ManageCollectionsModal } from './components/FavoriteCollections'
import { useGlobalClickSuppression } from './lib/clickSuppression'
import { buildNewApiEmbedSettings, clearNewApiEmbedScope, getNewApiEmbedContext, isNewApiEmbedRequested, setNewApiEmbedScope, startNewApiEmbed } from './lib/newApiEmbed'

let defaultConfigImportStarted = false

export default function App() {
  const [apiOnboardingOpen, setApiOnboardingOpen] = useState(false)
  const [embeddedReady, setEmbeddedReady] = useState(() => !isNewApiEmbedRequested())
  const [embeddedError, setEmbeddedError] = useState('')
  const appMode = useStore((s) => s.appMode)
  const showSettings = useStore((s) => s.showSettings)
  const sidebarCollapsed = useStore((s) => s.agentSidebarCollapsed)
  const filterFavorite = useStore((s) => s.filterFavorite)
  const activeFavoriteCollectionId = useStore((s) => s.activeFavoriteCollectionId)
  useDockerApiUrlMigrationNotice()
  useGlobalClickSuppression()

  useEffect(() => {
    if (!showSettings) setApiOnboardingOpen(false)
  }, [showSettings])

  useEffect(() => {
    if (isNewApiEmbedRequested()) {
      try {
        const context = getNewApiEmbedContext()
        const stop = startNewApiEmbed(context, async (config, signal) => {
          setNewApiEmbedScope(context, config.userId)
          await initStore()
          if (signal.aborted) return
          // 内嵌会话使用独立配置，不能被独立站的预置锁或旧 Key 覆盖。
          setPresetConfig(null)
          useStore.getState().setSettings(buildNewApiEmbedSettings(useStore.getState().settings, config))
          useStore.setState({ appMode: 'gallery', showSettings: false, settingsTabRequest: null })
          setApiOnboardingOpen(false)
          setEmbeddedReady(true)
        }, setEmbeddedError)
        return () => {
          stop()
          const settings = useStore.getState().settings
          useStore.setState({ settings: normalizeSettings({
            ...settings,
            apiKey: '',
            profiles: settings.profiles.map((profile) => ({ ...profile, apiKey: '', imageApiKey: undefined, textApiKey: undefined })),
          }) })
          clearNewApiEmbedScope()
        }
      } catch (error) {
        setEmbeddedError(error instanceof Error ? error.message : '内嵌页面配置无效。')
        return
      }
    }
    if (defaultConfigImportStarted) return
    defaultConfigImportStarted = true

    const searchParams = new URLSearchParams(window.location.search)
    const customProviderConfigUrl = getCustomProviderConfigUrl()
    const embeddedDefaultConfig = hasEmbeddedDefaultConfig()
    const loadDefaultConfig = () => embeddedDefaultConfig
      ? Promise.resolve().then(() => loadEmbeddedDefaultConfig())
      : loadCustomProviderSettingsFromUrl(customProviderConfigUrl)

    const applyUrlSettings = async (baseSettings: Partial<AppSettings>) => {
      const ids = getExplicitUrlSettingsIds(searchParams)
      const restored = await restoreExplicitPresetConfig(ids)
      const restoredSettings = useStore.getState().settings
      const sourceSettings = restored
        ? { ...restoredSettings, ...baseSettings, customProviders: restoredSettings.customProviders, profiles: restoredSettings.profiles }
        : baseSettings
      const nextSettings = buildSettingsFromUrlParams(sourceSettings, searchParams)
      return Object.keys(nextSettings).length ? nextSettings : sourceSettings
    }

    const clearAppliedUrlSettings = () => {
      if (!hasUrlSettingParams(searchParams)) return

      clearUrlSettingParams(searchParams)

      const nextSearch = searchParams.toString()
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
      window.history.replaceState(null, '', nextUrl)
    }

    void initStore()
      .then(async () => {
        const importedSettings = embeddedDefaultConfig || customProviderConfigUrl
          ? await loadDefaultConfig()
          : hasDefaultPresetConfig()
            ? {
                customProviders: [],
                profiles: [{ ...createDefaultOpenAIProfile(), isDefault: true }],
              }
            : null
        setPresetConfig(importedSettings)

        const state = useStore.getState()
        if (importedSettings) {
          await state.setPresetImportedSettings(importedSettings)
        } else if (state.previousPresetConfig) {
          await state.setPresetImportedSettings({ customProviders: [], profiles: [] })
        }

        const syncedState = useStore.getState()
        if (!importedSettings) {
          useStore.setState({ dismissedPresetProfileIds: [], dismissedPresetProviderIds: [] })
          if (syncedState.settings.profiles.some((profile) => profile.isDefault)) {
            syncedState.setSettings({
              profiles: syncedState.settings.profiles.map((profile) => profile.isDefault ? { ...profile, isDefault: undefined } : profile),
            })
          }
        }

        const current = useStore.getState()
        const presetIds = getPresetProfileIds()
        const defaultPresetId = getDefaultPresetProfileId()
        const settings = isPresetConfigOnlyEnabled()
          ? normalizeSettings({
              ...current.settings,
              activeProfileId: presetIds.has(current.settings.activeProfileId)
                ? current.settings.activeProfileId
                : defaultPresetId ?? [...presetIds][0],
              agentTextProfileId: current.settings.agentTextProfileId && presetIds.has(current.settings.agentTextProfileId)
                ? current.settings.agentTextProfileId
                : current.settings.profiles.find((profile) => presetIds.has(profile.id) && isAgentTextApiProfile(profile))?.id ?? null,
              agentImageProfileId: current.settings.agentImageProfileId && presetIds.has(current.settings.agentImageProfileId)
                ? current.settings.agentImageProfileId
                : defaultPresetId ?? [...presetIds][0],
            })
          : current.settings
        const nextSettings = migrateSettingsToServiceConfig(await applyUrlSettings(settings))
        current.setSettings(nextSettings)
        const keysReady = useStore.getState().appMode === 'agent'
          ? Boolean(getAgentTextApiProfile(nextSettings)?.apiKey.trim() && getAgentImageApiProfile(nextSettings)?.apiKey.trim())
          : Boolean(getGalleryApiProfile(nextSettings).apiKey.trim())
        if (!keysReady) {
          setApiOnboardingOpen(true)
          useStore.getState().setShowSettings(true, 'api')
        }
        clearAppliedUrlSettings()
      })
      .catch((error) => {
        console.warn('Failed to import preset config:', error)
        setPresetConfig(null)
        const state = useStore.getState()
        void applyUrlSettings(state.settings).then((settings) => {
          const nextSettings = migrateSettingsToServiceConfig(settings)
          useStore.getState().setSettings(nextSettings)
          const keysReady = useStore.getState().appMode === 'agent'
            ? Boolean(getAgentTextApiProfile(nextSettings)?.apiKey.trim() && getAgentImageApiProfile(nextSettings)?.apiKey.trim())
            : Boolean(getGalleryApiProfile(nextSettings).apiKey.trim())
          if (!keysReady) {
            setApiOnboardingOpen(true)
            useStore.getState().setShowSettings(true, 'api')
          }
          clearAppliedUrlSettings()
        })
      })
  }, [])

  useEffect(() => {
    const preventPageImageDrag = (e: DragEvent) => {
      if ((e.target as HTMLElement | null)?.closest('img')) {
        e.preventDefault()
      }
    }

    document.addEventListener('dragstart', preventPageImageDrag)
    return () => document.removeEventListener('dragstart', preventPageImageDrag)
  }, [])

  if (!embeddedReady || embeddedError) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-center">
        <div role={embeddedError ? 'alert' : 'status'} className="max-w-md space-y-4">
          <p>{embeddedError || '正在连接中转站并准备生图配置…'}</p>
          {embeddedError && <button className="rounded-xl bg-blue-500 px-4 py-2 text-white" onClick={() => window.location.reload()}>重新加载</button>}
        </div>
      </main>
    )
  }

  return (
    <div className={appMode === 'agent' ? 'agent-app' : undefined} style={appMode === 'agent' ? { '--agent-sidebar-width': sidebarCollapsed ? '64px' : '264px' } as CSSProperties : undefined}>
      <Header />
      {appMode === 'agent' ? (
        <AgentWorkspace />
      ) : (
        <main data-home-main data-drag-select-surface className="pb-48">
          <div className="safe-area-x max-w-7xl mx-auto">
            <SearchBar />
            {filterFavorite && !activeFavoriteCollectionId ? <FavoriteCollectionsView /> : <TaskGrid />}
          </div>
        </main>
      )}
      <InputBar />
      <DetailModal />
      <Lightbox />
      <SettingsModal onboarding={apiOnboardingOpen} onOnboardingClose={() => setApiOnboardingOpen(false)} />
      <ConfirmDialog />
      <SupportPromptModal />
      <FavoriteCollectionPickerModal />
      <ManageCollectionsModal />
      <Toast />
      <MaskEditorModal />
      <ImageContextMenu />
    </div>
  )
}
