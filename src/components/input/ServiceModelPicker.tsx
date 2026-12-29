import type { ApiProfile } from '../../types'
import { t, useLanguage } from '../../lib/i18n'
import useModelCatalog from '../../hooks/useModelCatalog'
import { getApiProfileKey, getServiceImageModel, getServiceTextModel, type ApiProfileModelGroup } from '../../providers/profileConfig'
import ModelPicker from './ModelPicker'

interface ServiceModelPickerProps {
  profile: ApiProfile
  purpose: 'gallery' | 'agent-image' | 'agent-text'
  settings?: boolean
  disabled?: boolean
  groups?: ApiProfileModelGroup[]
  canSwitchProfile?: boolean
  onOpenSettings?: () => void
  onChange: (profileId: string, model: string) => void
}

export default function ServiceModelPicker({
  profile, purpose, settings, disabled, groups, canSwitchProfile, onOpenSettings, onChange,
}: ServiceModelPickerProps) {
  useLanguage()
  const isText = purpose === 'agent-text'
  const isGallery = purpose === 'gallery'
  const value = isText ? getServiceTextModel(profile) : getServiceImageModel(profile, isGallery ? 'gallery' : 'agent')
  // 原生 Agent 请求（含图像工具）共用对话凭据。
  const useTextKey = isText || (!isGallery && profile.usage?.agent?.mode === 'native')
  const catalog = useModelCatalog({ ...profile, apiKey: getApiProfileKey(profile, useTextKey ? 'text' : 'image') }, !disabled)
  const configuredGroups = groups ?? [{
    profileId: profile.id, name: profile.name, provider: profile.provider, providerLabel: 'OpenAI', models: [],
  }]
  const localGroups = configuredGroups.map((group) => group.profileId === profile.id
    ? { ...group, models: Array.from(new Set([value, ...catalog.models, ...group.models].filter(Boolean))) }
    : group)
  const label = isGallery
    ? settings ? t('mhenwa.galleryModelPicker') : t('mhenwa.galleryPicker')
    : isText
      ? settings ? t('mhenwa.agentTextPicker') : t('mhenwa.textPicker')
      : settings ? t('mhenwa.agentImagePicker') : t('mhenwa.imagePicker')
  return (
    <ModelPicker
      value={value}
      groups={localGroups}
      activeProfileId={profile.id}
      disabled={disabled}
      canSwitchProfile={Boolean(canSwitchProfile)}
      catalog={catalog}
      prefix={settings || isGallery ? undefined : isText ? t('mhenwa.chat') : t('mhenwa.image')}
      ariaLabel={label}
      onChange={onChange}
      onOpenSettings={onOpenSettings ?? (() => {})}
    />
  )
}
