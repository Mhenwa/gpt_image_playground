import { Trans } from 'react-i18next'
import type { ApiProfile, AppSettings, CustomProviderDefinition, ReasoningEffort } from '../../types'
import { REASONING_EFFORT_VALUES } from '../../types'
import { DEFAULT_SVG_MODEL, getImageModelFamily, isGeminiTextModel, isGptImage26PlusModel, partitionSupportedModels, usesNativeGeminiTextApi } from '../../domain/image'
import { normalizeStreamPartialImages } from '../../lib/defaultApiUrl'
import { getProfileModelListCheckRole } from '../../lib/modelSupportHelpers'
import { isTauri } from '../../lib/platform'
import { getPresetProfileIds, getPresetProfileDescription, isPresetConfigOnlyEnabled, isPresetProviderDeletionPrevented, isPresetProviderLocked } from '../../lib/presetConfig'
import { getApiProfileDisplayName } from '../../lib/profileDisplay'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { applyCustomProviderDeletion } from '../../lib/settingsActions'
import { DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL, resolveServiceGalleryProfile, getCustomProviderDefinition, resolveApiProfileModel, shouldReturnBase64, splitModelList, switchApiProfileProvider } from '../../providers/profileConfig'
import { builtinAdapters } from '../../providers/registry'
import type { ProviderAdapter } from '../../providers/types'
import { useStore } from '../../store'
import { DEFAULT_SETTINGS, normalizeSettings } from '../../store/settingsSchema'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { InfoCircleIcon } from '../icons'
import MarkdownRenderer from '../MarkdownRenderer'
import { updateServiceModel } from '../../lib/serviceModelSelection'
import ServiceModelPicker from '../input/ServiceModelPicker'
import AgentSettingsTab from './AgentSettingsTab'
import ServiceKeys from './ServiceKeys'
import Select from '../Select'
import { Switch } from '../Switch'
import ApiProfileList from './ApiProfileList'
import ModelIdInput from './ModelIdInput'
import { SETTING_INPUT_CLASS, SETTING_NUMBER_SM_CLASS, SETTING_SELECT_MD_CLASS, SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS, SettingRow } from './settingFields'
import { i18n, t, translateMessage, useLanguage } from '../../lib/i18n'

const ADD_CUSTOM_PROVIDER_VALUE = ''

export type ServiceSection = 'global' | 'gallery' | 'agent'

interface ApiSettingsTabProps {
  onboarding?: boolean
  section?: ServiceSection
  setSection?: (section: ServiceSection) => void
  draft: AppSettings
  activeProfile: ApiProfile
  activeProfileLocked: boolean
  adapter: ProviderAdapter
  proxy: { available: boolean, locked: boolean, checked: boolean }
  updateActiveProfile: (patch: Partial<ApiProfile>, commit?: boolean, profileId?: string) => void
  commitSettings: (next: AppSettings) => void
  onEditProvider: (provider: CustomProviderDefinition | null) => void
  onOpenModelList: () => void
  onCopyImportUrl: (profile: ApiProfile) => void
}

export default function ApiSettingsTab({
  onboarding, section = 'global', setSection,
  draft, activeProfile, activeProfileLocked, adapter, proxy,
  updateActiveProfile, commitSettings, onEditProvider, onOpenModelList, onCopyImportUrl,
}: ApiSettingsTabProps) {
  useLanguage()
  const dismissPresetProvider = useStore((s) => s.dismissPresetProvider)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const activePresetDescription = getPresetProfileDescription(activeProfile.id)
  const { defaults, features, customProvider: activeCustomProvider } = adapter
  const apiProxyEnabled = proxy.available && proxy.checked
  const defaultModel = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : defaults.defaultModel(activeProfile.apiMode)
  const resolvedActiveProfile = activeProfile.usage ? resolveServiceGalleryProfile(activeProfile) : resolveApiProfileModel(activeProfile, undefined, activeCustomProvider)
  const activeImageFamily = getImageModelFamily(resolvedActiveProfile)
  const supportsNativeTransparent = features.nativeTransparent(resolvedActiveProfile.model, resolvedActiveProfile.apiMode)
  const isResponsesProfile = (activeProfile.usage ? resolvedActiveProfile : activeProfile).apiMode === 'responses'
  const configuredModels = splitModelList(activeProfile.usage ? resolvedActiveProfile.model : activeProfile.model)
  const hasGeminiTextModel = (activeProfile.provider === 'google' || activeProfile.provider === 'new-api')
    && configuredModels.some(isGeminiTextModel)
  const showReasoningEffort = isResponsesProfile || hasGeminiTextModel
  const hasGeminiStreamModel = activeProfile.provider === 'google'
    || (activeProfile.provider === 'new-api' && configuredModels.some((model) => getImageModelFamily({ ...activeProfile, model }) === 'gemini' || isGeminiTextModel(model)))
  const hasOpenAiStreamModel = features.streaming && activeProfile.provider !== 'google' && (
    configuredModels.length
      ? configuredModels.some((model) => !getImageModelFamily({ ...activeProfile, model }) && !usesNativeGeminiTextApi({ ...activeProfile, model }))
      : !activeImageFamily
  )
  const showStreamingSwitch = hasGeminiStreamModel || hasOpenAiStreamModel
  const showStreamPartialImages = hasOpenAiStreamModel
  // 只有 GPT Image 2.6 及以上通过外部文本模型编写 SVG，才需要填写编写 SVG 的文本模型
  const showSvgModel = !activeProfile.codexCli && (configuredModels.some(isGptImage26PlusModel)
    || isResponsesProfile && isGptImage26PlusModel((activeProfile.usage ? resolvedActiveProfile : activeProfile).imageGenerationModel || DEFAULT_IMAGES_MODEL))
  const removalLocation = isTauri ? t('apiSettingsTab.locally') : t('apiSettingsTab.inTheBrowser')
  const modelFieldLabel = isResponsesProfile && activeProfile.provider !== 'new-api' ? t('apiSettingsTab.textModelId') : t('common.modelId')

  const defaultProviderOrder = [...builtinAdapters.keys(), ...draft.customProviders.map((p) => p.id)]
  const providerOrder = draft.providerOrder || defaultProviderOrder

  const unorderedProviderOptions = [
    ...Array.from(builtinAdapters.values(), (item) => ({
      label: item.id === 'openai' ? t('apiSettingsTab.openaiCompatibleApi') : getApiProviderDisplayLabel(draft, item.id),
      value: item.id,
      draggable: true,
    })),
    ...draft.customProviders.map((provider) => {
      const actions = [
        ...(!presetConfigOnly && !isPresetProviderLocked(provider.id) ? [{ kind: 'edit' as const, label: t('common.edit'), onClick: () => onEditProvider(provider) }] : []),
        ...(!presetConfigOnly && !isPresetProviderDeletionPrevented(provider.id, draft.profiles) ? [{
          kind: 'delete' as const,
          label: t('common.delete'),
          variant: 'danger' as const,
          onClick: () => confirmDeleteCustomProvider(provider),
        }] : []),
      ]
      return {
        label: provider.name,
        value: provider.id,
        draggable: true,
        actions: actions.length ? actions : undefined,
      }
    }),
  ]

  const providerOptions = [
    ...(!presetConfigOnly && !activeProfileLocked
      ? [{ label: t('common.createCustomProvider'), value: ADD_CUSTOM_PROVIDER_VALUE, variant: 'action' as const }]
      : []),
    ...unorderedProviderOptions.sort((a, b) => {
      const aIndex = providerOrder.indexOf(String(a.value))
      const bIndex = providerOrder.indexOf(String(b.value))
      const validA = aIndex !== -1 ? aIndex : defaultProviderOrder.indexOf(String(a.value))
      const validB = bIndex !== -1 ? bIndex : defaultProviderOrder.indexOf(String(b.value))
      return validA - validB
    }),
  ]

  const handleProviderReorder = (sourceValue: string | number, targetValue: string | number, position: 'before' | 'after' | null) => {
    const sourceIndex = providerOrder.indexOf(String(sourceValue))
    const targetIndex = providerOrder.indexOf(String(targetValue))
    if (sourceIndex < 0 || targetIndex < 0) return

    const newOrder = [...providerOrder]
    const [removed] = newOrder.splice(sourceIndex, 1)

    let newTargetIndex = targetIndex
    if (position === 'after') newTargetIndex++
    if (sourceIndex < targetIndex) newTargetIndex--

    newOrder.splice(newTargetIndex, 0, removed)

    const nextDraft = normalizeSettings({ ...draft, providerOrder: newOrder })
    commitSettings(nextDraft)
  }

  const handleProviderTypeChange = (value: string | number) => {
    if (presetConfigOnly || activeProfileLocked) return
    if (value === ADD_CUSTOM_PROVIDER_VALUE) {
      onEditProvider(null)
      return
    }

    const provider = String(value) as ApiProfile['provider']
    const customProvider = getCustomProviderDefinition(draft, provider) ?? undefined
    updateActiveProfile(switchApiProfileProvider(activeProfile, provider, customProvider), true)
  }

  function confirmDeleteCustomProvider(provider: CustomProviderDefinition) {
    if (presetConfigOnly || isPresetProviderDeletionPrevented(provider.id, draft.profiles)) return
    setConfirmDialog({
      title: t('apiSettingsTab.deleteProvider'),
      message: t('apiSettingsTab.deleteTheCustomProviderConfigurationsUsingIt', { name: provider.name }),
      tone: 'danger',
      action: () => deleteCustomProvider(provider),
    })
  }

  function deleteCustomProvider(provider: CustomProviderDefinition) {
    if (applyCustomProviderDeletion(draft, provider.id, { dismissPresetProvider, commit: commitSettings })) return
    showToast(t('apiSettingsTab.providerDeleted'), 'success')
  }

  const activeProfileId = activeProfile.id
  const activeProfileDisplayName = getApiProfileDisplayName(activeProfile)
  const inlineCode = <code className="rounded bg-fill px-1 py-0.5" />

  function confirmUnsupportedModels(
    fieldLabel: string,
    models: string[],
    role: 'any' | 'image' | 'text',
    onRemove: (supported: string[]) => void,
  ) {
    if (!models.length) return
    const { supported, unsupported } = partitionSupportedModels(activeProfile, models, { role, customProvider: activeCustomProvider })
    if (!unsupported.length) return
    setConfirmDialog({
      title: t('apiSettingsTab.containsUnsupportedModels', { fieldLabel }),
      message: t('apiSettingsTab.theFollowingModelsAreUnsupportedInThis'),
      content: (
        <ul className="space-y-1.5 text-xs text-fg-secondary">
          {unsupported.map((item) => (
            <li key={item.model} className="rounded-xl bg-fill px-3 py-2 break-all">
              <div className="font-mono font-medium text-fg">{item.model}</div>
              <div className="mt-0.5 text-fg-muted">{translateMessage(item.reason)}</div>
            </li>
          ))}
        </ul>
      ),
      confirmText: t('apiSettingsTab.removeUnsupportedModels'),
      cancelText: t('apiSettingsTab.keep'),
      action: () => onRemove(supported),
    })
  }

  const usage = activeProfile.usage
  const agentMode = usage?.agent?.mode ?? 'hybrid'
  const tabs = { global: t('mhenwa.globalTab'), gallery: t('mhenwa.galleryTab'), agent: t('mhenwa.agentTab') }
  const profileList = (
      <div>
        <ApiProfileList
          draft={draft}
          activeProfile={activeProfile}
          commitSettings={commitSettings}
          onCopyImportUrl={onCopyImportUrl}
        />
        {activePresetDescription && (
          <div data-selectable-text className="mt-2.5 flex items-start gap-3 rounded-xl border border-transparent bg-fill px-3.5 py-3 text-sm leading-relaxed text-fg-secondary">
            <InfoCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-blue-500" aria-hidden="true" />
            <MarkdownRenderer content={activePresetDescription} className="min-w-0 flex-1" />
          </div>
        )}
        {!presetConfigOnly && !activeProfileLocked && (
          <SettingRow
            className="mt-4 block"
            label={t('common.showInTheModelPicker')}
            control={(
              <Switch
                checked={Boolean(activeProfile.showInModelList)}
                onChange={(checked) => updateActiveProfile({ showInModelList: checked || undefined }, true)}
                label={t('common.showInTheModelPicker')}
              />
            )}
            description={t('apiSettingsTab.showThisConfigurationAndItsModelsIn')}
          />
        )}
      </div>
  )
  const connection = (
    <>
      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('apiSettingsTab.configurationName')}</span>
        <input
          aria-label={t('apiSettingsTab.configurationName')}
          value={activeProfileDisplayName}
          onChange={(e) => updateActiveProfile({ name: e.target.value })}
          onBlur={(e) => {
            if (activeProfileDisplayName !== activeProfile.name && e.target.value === activeProfileDisplayName) return
            updateActiveProfile({ name: e.target.value }, true)
          }}
          type="text"
          disabled={activeProfileLocked}
          className={SETTING_INPUT_CLASS}
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.providerType')}</span>
        <Select
          value={activeProfile.provider}
          onChange={handleProviderTypeChange}
          onReorder={handleProviderReorder}
          options={providerOptions}
          disabled={presetConfigOnly || activeProfileLocked}
          className={SETTING_SELECT_MD_CLASS}
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('apiSettingsTab.apiUrlLabel')}</span>
        <input
          aria-label={t('apiSettingsTab.apiUrlLabel')}
          value={activeProfile.baseUrl}
          onChange={(e) => updateActiveProfile({ baseUrl: e.target.value })}
          onBlur={(e) => updateActiveProfile({ baseUrl: e.target.value }, true)}
          type="text"
          disabled={apiProxyEnabled || activeProfileLocked}
          placeholder={activeProfile.provider === 'new-api' ? 'https://newapi.example.com' : defaults.baseUrl}
          className={`${SETTING_INPUT_CLASS} ${apiProxyEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        />
        <div data-selectable-text className="mt-1.5 min-h-[22px] flex items-center text-xs leading-relaxed text-fg-muted">
          {apiProxyEnabled ? (
            <span className="text-yellow-600 dark:text-yellow-500">{t('apiSettingsTab.proxyIsEnabledTheDeploymentControlsThe')}</span>
          ) : activeProfile.provider === 'new-api' ? (
            <span>
              <Trans
                i18n={i18n}
                i18nKey="apiSettingsTab.newApiUrlDescription"
                components={{ code: inlineCode }}
              />
            </span>
          ) : activeProfile.provider === 'fal' ? (
            <span>
              <Trans
                i18n={i18n}
                i18nKey="apiSettingsTab.falUrlDescription"
                values={{ baseUrl: defaults.baseUrl }}
                components={{ code: inlineCode }}
              />
            </span>
          ) : defaults.apiVersion !== 'v1' ? (
            <span>
              <Trans
                i18n={i18n}
                i18nKey="apiSettingsTab.customVersionUrlDescription"
                values={{ apiVersion: defaults.apiVersion }}
                components={{ code: inlineCode }}
              />
            </span>
          ) : (
            <span>
              <Trans
                i18n={i18n}
                i18nKey="apiSettingsTab.defaultUrlDescription"
                components={{ code: inlineCode }}
              />
            </span>
          )}
        </div>
      </div>

      {proxy.available && (
        <SettingRow
          label={t('common.apiProxy')}
          control={(
            <Switch
              checked={proxy.checked}
              onChange={(checked) => {
                if (!proxy.locked && !activeProfileLocked) updateActiveProfile({ apiProxy: checked }, true)
              }}
              disabled={proxy.locked || activeProfileLocked}
              label={t('common.apiProxy')}
            />
          )}
          description={proxy.locked
            ? t('apiSettingsTab.thisDeploymentRequiresTheProxyRequestsGo')
            : t('apiSettingsTab.theServerForwardsRequestsToTheUpstream')}
        />
      )}
    </>
  )
  const globalOptions = (
    <>
      {showSvgModel && (
        <div className="space-y-3">
          <div className="block">
            <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.svgAuthoringModelId')}</span>
            <input
              aria-label={t('common.svgAuthoringModelId')}
              value={activeProfile.svgModel ?? ''}
              onChange={(e) => updateActiveProfile({ svgModel: e.target.value })}
              onBlur={(e) => {
                const trimmed = e.target.value.trim()
                updateActiveProfile({ svgModel: trimmed || undefined }, true)
                if (trimmed) {
                  confirmUnsupportedModels(t('common.svgAuthoringModelId'), [trimmed], 'text', (supported) => {
                    updateActiveProfile({ svgModel: supported[0] || undefined }, true, activeProfileId)
                  })
                }
              }}
              type="text"
              disabled={activeProfileLocked}
              placeholder={!features.supportsSvgOptions ? t('apiSettingsTab.leaveBlankToUseTheDefaultApi') : isResponsesProfile ? t('apiSettingsTab.leaveBlankToUseTheResponsesModel') : DEFAULT_SVG_MODEL}
              className={SETTING_INPUT_CLASS}
            />
            <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
              {!features.supportsSvgOptions
                ? t('apiSettingsTab.forSvgOutputTheImageModelGenerates')
                : isResponsesProfile
                  ? t('apiSettingsTab.svgModelDescriptionResponses')
                  : <Trans i18n={i18n} i18nKey="apiSettingsTab.svgModelDescriptionDefault" values={{ defaultModel: DEFAULT_SVG_MODEL }} components={{ code: inlineCode }} />}
            </div>
          </div>
          {features.supportsSvgOptions && (
            <SettingRow
              label={t('common.svgReasoningEffort')}
              control={(
                <div className={SETTING_SELECT_WRAPPER_CLASS}>
                  <Select
                    fitOptions
                    value={activeProfile.svgReasoningEffort ?? ''}
                    onChange={(value) => updateActiveProfile({ svgReasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                    options={[
                      { label: t('common.default'), value: '' },
                      ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                    ]}
                    disabled={activeProfileLocked}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={t('apiSettingsTab.higherReasoningLevelsTakeLongerAndCan2')}
            />
          )}
        </div>
      )}

      {showStreamingSwitch && (
        <div className="block space-y-3">
          <SettingRow
            label={t('common.streaming')}
            control={(
              <Switch
                checked={Boolean(activeProfile.streamImages)}
                onChange={(checked) => updateActiveProfile({ streamImages: checked }, true)}
                disabled={activeProfileLocked}
                label={t('common.streaming')}
              />
            )}
            description={showStreamPartialImages
              ? t('apiSettingsTab.streamResponsesWhereSupportedByTheProvider')
              : t('apiSettingsTab.streamIntermediateImagePreviewsDuringGenerationGateway')}
          />
          {showStreamPartialImages && (
            <SettingRow
              className={activeProfile.streamImages ? 'block' : 'block opacity-60'}
              label={t('common.numberOfPreviewImages')}
              control={(
                <div className={SETTING_SELECT_WRAPPER_CLASS}>
                  <Select
                    fitOptions
                    value={normalizeStreamPartialImages(activeProfile.streamPartialImages)}
                    onChange={(value) => updateActiveProfile({ streamPartialImages: normalizeStreamPartialImages(value) }, true)}
                    disabled={!activeProfile.streamImages || activeProfileLocked}
                    options={[
                      { label: t('apiSettingsTab.0None'), value: 0 },
                      { label: t('apiSettingsTab.1Image'), value: 1 },
                      { label: t('apiSettingsTab.2Images'), value: 2 },
                      { label: t('apiSettingsTab.3Images'), value: 3 },
                    ]}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={(
                <Trans
                  i18n={i18n}
                  i18nKey="apiSettingsTab.streamPartialImagesDescription"
                  components={{ code: inlineCode }}
                />
              )}
            />
          )}
        </div>
      )}

      <SettingRow
        label={t('common.transparentBackgroundMethod')}
        control={(
          <div className={SETTING_SELECT_WRAPPER_CLASS}>
            <Select
              fitOptions
              value={resolvedActiveProfile.transparentBackgroundMethod}
              onChange={(value) => updateActiveProfile({ transparentBackgroundMethod: value as ApiProfile['transparentBackgroundMethod'] }, true)}
              options={[
                { label: t('common.nativeApi'), value: 'api' },
                { label: t('common.localProcessing'), value: 'local' },
              ]}
              disabled={activeProfileLocked || !supportsNativeTransparent}
              className={SETTING_SELECT_SM_CLASS}
            />
          </div>
        )}
        description={(
          supportsNativeTransparent
            ? t('apiSettingsTab.nativeApiRequestsATransparentBackgroundAnd', { removalLocation })
            : activeImageFamily
              ? t('apiSettingsTab.thisModelUsesLocalProcessingToMake')
              : <Trans i18n={i18n} i18nKey="apiSettingsTab.manifestMissingBackgroundDescription" components={{ code: inlineCode }} />
        )}
      />

      {features.responseFormatB64Json && !(activeProfile.provider === 'new-api' && (activeImageFamily === 'gemini' || resolvedActiveProfile.apiMode === 'responses' || usesNativeGeminiTextApi(resolvedActiveProfile))) && (
        <SettingRow
          label={t('common.returnBase64ImageData')}
          control={(
            <Switch
              checked={shouldReturnBase64(activeProfile)}
              onChange={(checked) => updateActiveProfile({ responseFormatB64Json: checked }, true)}
              disabled={activeProfileLocked}
              label={t('common.returnBase64ImageData')}
            />
          )}
          description={(
            <Trans
              i18n={i18n}
              i18nKey={isTauri ? 'apiSettingsTab.base64DescriptionDesktop' : 'apiSettingsTab.base64DescriptionWeb'}
              components={{ code: inlineCode }}
            />
          )}
        />
      )}

      {features.codexCli && !activeImageFamily && !usesNativeGeminiTextApi(resolvedActiveProfile) && (
        <SettingRow
          label={t('common.codexCliCompatibilityMode')}
          control={(
            <Switch
              checked={activeProfile.codexCli}
              onChange={(checked) => updateActiveProfile({ codexCli: checked }, true)}
              disabled={activeProfileLocked}
              label={t('common.codexCliCompatibilityMode')}
            />
          )}
          description={(
            <Trans
              i18n={i18n}
              i18nKey="apiSettingsTab.codexCliDescription"
              components={{ code: inlineCode }}
            />
          )}
        />
      )}

      {!features.optionalBaseUrl && (
        <SettingRow
          label={t('common.requestTimeoutSeconds')}
          control={(
            <div className="w-20 shrink-0">
              <BoundedNumberInput
                key={`${activeProfileId}-timeout`}
                label={t('common.requestTimeoutSeconds')}
                value={activeProfile.timeout}
                min={10}
                max={600}
                emptyValue={DEFAULT_SETTINGS.timeout}
                disabled={activeProfileLocked}
                onCommit={(timeout) => updateActiveProfile({ timeout }, true, activeProfileId)}
                className={SETTING_NUMBER_SM_CLASS}
              />
            </div>
          )}
          description={t('apiSettingsTab.maximumWaitPerRequest10600Seconds', { timeout: DEFAULT_SETTINGS.timeout })}
        />
      )}
    </>
  )
  const credentials = (
    <ServiceKeys profile={activeProfile} onboarding={onboarding} placeholder={defaults.apiKeyPlaceholder} update={updateActiveProfile}>
      {onboarding && (
        <>
          <label className="block text-sm text-fg-secondary">
            {t('mhenwa.apiService')}
            <select
              className={SETTING_INPUT_CLASS + ' mt-1.5'}
              aria-label={t('mhenwa.apiService')}
              value={activeProfile.id}
              onChange={(event) => commitSettings({ ...draft, activeProfileId: event.target.value })}
            >
              {draft.profiles.filter((item) => !presetConfigOnly || getPresetProfileIds().has(item.id)).map((item) => (
                <option key={item.id} value={item.id}>{getApiProfileDisplayName(item)}</option>
              ))}
            </select>
          </label>
          {connection}
          {globalOptions}
        </>
      )}
    </ServiceKeys>
  )

  if (onboarding) {
    return (
      <div className="space-y-4" role="tabpanel" aria-label={tabs.global}>
        <p className="text-sm leading-relaxed text-fg-secondary">
          {t('mhenwa.welcome')}{' '}
          <a className="text-tone-blue hover:underline" href="https://docs.mhenwa.cc/image-playground-intro/" target="_blank" rel="noreferrer">{t('mhenwa.guide')}</a>
        </p>
        {credentials}
      </div>
    )
  }

  if (!usage) return (
    <div className="space-y-4">
      {profileList}
      {connection}
      {credentials}
      {features.apiModes.includes('responses') && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.apiEndpoint')}</span>
          <Select
            value={activeProfile.apiMode ?? DEFAULT_SETTINGS.apiMode}
            onChange={(value) => {
              const apiMode = value as AppSettings['apiMode']
              updateActiveProfile({ apiMode }, true)
            }}
            options={[
              { label: 'Images API (/v1/images)', value: 'images' },
              { label: 'Responses API (/v1/responses)', value: 'responses' },
            ]}
            disabled={activeProfileLocked}
            className={SETTING_SELECT_MD_CLASS}
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
            <Trans
              i18n={i18n}
              i18nKey={activeProfile.provider === 'new-api' ? 'apiSettingsTab.apiEndpointDescriptionNewApi' : 'apiSettingsTab.apiEndpointDescription'}
              components={{ code: inlineCode }}
            />
          </div>
        </div>
      )}

      <div className="block">
        <div className="mb-1.5 flex items-center justify-between gap-3 text-sm text-fg-secondary">
          <span>{modelFieldLabel}</span>
          {features.modelList && (
            <button type="button" disabled={activeProfileLocked} onClick={(event) => {
              event.currentTarget.focus()
              onOpenModelList()
            }}
              className="text-xs text-blue-500 hover:text-blue-600 disabled:opacity-50">{t('common.fetchModelList')}</button>
          )}
        </div>
        <ModelIdInput
          key={`${activeProfile.id}-model`}
          aria-label={modelFieldLabel}
          value={activeProfile.model}
          onChange={(value) => updateActiveProfile({ model: value })}
          onBlur={(value) => {
            updateActiveProfile({ model: value }, true)
            confirmUnsupportedModels(modelFieldLabel, splitModelList(value), getProfileModelListCheckRole(activeProfile), (supported) => {
              updateActiveProfile({ model: supported.join(', ') }, true, activeProfileId)
            })
          }}
          disabled={activeProfileLocked}
          placeholder={defaultModel}
        />
        <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
          {activeProfile.provider === 'fal' ? (
            <MarkdownRenderer
              content={t('apiSettingsTab.supportsGptImageHttpsFalAiExplore')}
            />
          ) : activeProfile.provider === 'google' ? (
            <Trans i18n={i18n} i18nKey="apiSettingsTab.googleModelsDescription" values={{ defaultModel }} components={{ code: inlineCode }} />
          ) : activeProfile.provider === 'new-api' && isResponsesProfile ? (
            <Trans i18n={i18n} i18nKey="apiSettingsTab.newApiResponsesModelsDescription" values={{ defaultModel: DEFAULT_RESPONSES_MODEL }} components={{ code: inlineCode }} />
          ) : activeProfile.provider === 'new-api' ? (
            <>{t('apiSettingsTab.supportsGptImageGeminiGrokAndSeedream')}</>
          ) : !features.openAICompatible ? (
            <Trans i18n={i18n} i18nKey="apiSettingsTab.nonOpenAiModelsDescription" values={{ defaultModel }} components={{ code: inlineCode }} />
          ) : activeCustomProvider ? (
            <Trans i18n={i18n} i18nKey="apiSettingsTab.customProviderModelsDescription" values={{ providerName: getApiProviderDisplayLabel(draft, activeProfile.provider) }} components={{ code: inlineCode }} />
          ) : isResponsesProfile ? (
            <Trans i18n={i18n} i18nKey="apiSettingsTab.responsesModelsDescription" values={{ defaultModel: DEFAULT_RESPONSES_MODEL }} components={{ code: inlineCode }} />
          ) : (
            <>{t('apiSettingsTab.supportsGptImageGeminiGrokAndSeedream2')}</>
          )}
          {t('apiSettingsTab.separateMultipleModelsWithCommasSwitchBetween')}
          {features.apiModes.includes('responses') && (
            <Trans i18n={i18n} i18nKey="apiSettingsTab.modelUrlParamHint" components={{ code: inlineCode }} />
          )}
        </div>
      </div>

      {showReasoningEffort && (
        <SettingRow
          label={t('common.reasoningEffort')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={activeProfile.reasoningEffort ?? ''}
                onChange={(value) => updateActiveProfile({ reasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                options={[
                  { label: t('common.default'), value: '' },
                  ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                ]}
                disabled={activeProfileLocked}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={(
            <Trans
              i18n={i18n}
              i18nKey="apiSettingsTab.reasoningEffortDescription"
              components={{ code: inlineCode }}
            />
          )}
        />
      )}

      {isResponsesProfile && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.imageModelId')}</span>
          <input
            aria-label={t('common.imageModelId')}
            value={activeProfile.imageGenerationModel ?? ''}
            onChange={(e) => updateActiveProfile({ imageGenerationModel: e.target.value })}
            onBlur={(e) => {
              const value = e.target.value
              updateActiveProfile({ imageGenerationModel: value }, true)
              const trimmed = value.trim()
              if (trimmed) {
                confirmUnsupportedModels(t('common.imageModelId'), [trimmed], 'image', (supported) => {
                  updateActiveProfile({ imageGenerationModel: supported[0] ?? '' }, true, activeProfileId)
                })
              }
            }}
            type="text"
            disabled={activeProfileLocked}
            placeholder={t('apiSettingsTab.leaveBlankToUseTheApiDefault')}
            className={SETTING_INPUT_CLASS}
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
            <Trans
              i18n={i18n}
              i18nKey="apiSettingsTab.imageModelDescription"
              values={{ defaultModel: DEFAULT_IMAGES_MODEL }}
              components={{ code: inlineCode }}
            />
          </div>
        </div>
      )}
      {globalOptions}
    </div>
  )

  const picker = (purpose: 'gallery' | 'agent-text' | 'agent-image') => (
    <div className="space-y-1.5">
      <span className="block text-sm text-fg-secondary">{purpose === 'agent-text' ? t('mhenwa.chatModel') : t('mhenwa.imageModel')}</span>
      <ServiceModelPicker
        settings
        profile={activeProfile}
        purpose={purpose}
        disabled={activeProfileLocked || (purpose !== 'gallery' && agentMode === 'off' && !(purpose === 'agent-text' && isResponsesProfile))}
        onChange={(_, model) => updateActiveProfile({ usage: updateServiceModel(activeProfile, purpose, model).usage }, true)}
      />
    </div>
  )
  const galleryOptions = (
    <>
      <SettingRow
        label={t('common.apiEndpoint')}
        control={(
          <div className={SETTING_SELECT_WRAPPER_CLASS}>
            <Select
              fitOptions
              value={usage.gallery?.apiMode ?? 'images'}
              onChange={(value) => updateActiveProfile({ usage: { ...usage, gallery: { ...usage.gallery, apiMode: value === 'responses' ? 'responses' : 'images' } } }, true)}
              options={[{ label: 'Images API', value: 'images' }, { label: 'Responses API', value: 'responses' }]}
              disabled={activeProfileLocked}
              className={SETTING_SELECT_MD_CLASS}
            />
          </div>
        )}
        description={isResponsesProfile ? t('mhenwa.galleryResponses') : undefined}
      />
      {picker('gallery')}
    </>
  )
  const agentOptions = (
    <>
      <SettingRow
        label={t('mhenwa.agentMode')}
        control={(
          <div className={SETTING_SELECT_WRAPPER_CLASS}>
            <Select
              fitOptions
              value={agentMode}
              onChange={(value) => updateActiveProfile({ usage: { ...usage, agent: { ...usage.agent, mode: value === 'off' || value === 'native' ? value : 'hybrid' } } }, true)}
              options={[
                { label: t('mhenwa.hybrid'), value: 'hybrid' },
                ...(activeProfile.agentToolFormat === 'json' ? [] : [{ label: t('mhenwa.native'), value: 'native' }]),
                { label: t('common.off'), value: 'off' },
              ]}
              disabled={activeProfileLocked}
              className={SETTING_SELECT_MD_CLASS}
            />
          </div>
        )}
        description={agentMode === 'off' ? t('mhenwa.offDesc') : agentMode === 'native' ? t('mhenwa.nativeDesc') : t('mhenwa.hybridDesc')}
      />
      {activeProfile.agentToolFormat === 'json' && <p className="text-xs text-fg-muted">{t('mhenwa.jsonDesc')}</p>}
      {picker('agent-text')}
      {picker('agent-image')}
      {agentMode !== 'off' && (
        <SettingRow
          label={t('common.reasoningEffort')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={activeProfile.reasoningEffort ?? ''}
                onChange={(value) => updateActiveProfile({ reasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                options={[
                  { label: t('common.default'), value: '' },
                  ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                ]}
                disabled={activeProfileLocked}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={(
            <Trans
              i18n={i18n}
              i18nKey="apiSettingsTab.reasoningEffortDescription"
              components={{ code: inlineCode }}
            />
          )}
        />
      )}
      {agentMode !== 'off' && <AgentSettingsTab service draft={draft} commitSettings={commitSettings} />}
    </>
  )

  return (
    <div className="space-y-4">
      {profileList}
      <div role="tablist" aria-label={t('mhenwa.modelRole')} className="flex gap-1 rounded-xl bg-fill p-1">
        {(Object.keys(tabs) as ServiceSection[]).map((key) => (
          <button
            type="button" role="tab" key={key} aria-selected={section === key}
            onClick={() => setSection?.(key)}
            className={section === key ? 'raised flex-1 rounded-lg px-1 py-2 text-xs font-medium text-tone-blue' : 'flex-1 rounded-lg px-1 py-2 text-xs text-fg-muted hover:text-fg'}
          >
            {tabs[key]}
          </button>
        ))}
      </div>
      <div className="space-y-4" role="tabpanel" aria-label={tabs[section]}>
        {section === 'global' && <>{connection}{credentials}{globalOptions}</>}
        {section === 'gallery' && galleryOptions}
        {section === 'agent' && agentOptions}
      </div>
    </div>
  )
}
