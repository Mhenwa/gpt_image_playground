import { useState, type ReactNode } from 'react'
import { t, useLanguage } from '../../lib/i18n'
import type { ApiProfile } from '../../types'
import { ChevronDownIcon } from '../icons'
import { PasswordInput } from '../PasswordInput'
import { SETTING_INPUT_CLASS } from './settingFields'

interface ServiceKeysProps {
  profile: ApiProfile
  onboarding?: boolean
  placeholder?: string
  update: (patch: Partial<ApiProfile>, commit?: boolean) => void
  children?: ReactNode
}

export default function ServiceKeys({ profile, onboarding, placeholder, update, children }: ServiceKeysProps) {
  useLanguage()
  const [advanced, setAdvanced] = useState(false)
  const splitSupported = profile.provider === 'openai'
  const separate = Boolean(splitSupported && profile.imageApiKey?.trim() && profile.textApiKey?.trim())
  const advancedId = onboarding ? 'api-connection-advanced' : 'api-key-advanced'
  const fields = [
    { name: 'imageApiKey', label: t('mhenwa.keyImage'), show: t('mhenwa.showImageKey'), hide: t('mhenwa.hideImageKey') },
    { name: 'textApiKey', label: t('mhenwa.keyText'), show: t('mhenwa.showTextKey'), hide: t('mhenwa.hideTextKey') },
  ] as const

  return (
    <div className="space-y-3">
      <div>
        <span className="mb-1.5 block text-sm text-fg-secondary">API Key</span>
        <PasswordInput
          aria-label="API Key"
          key={profile.id}
          autoFocus={onboarding && !separate}
          autoComplete="off"
          disabled={separate}
          maskable={!separate}
          value={separate ? t('mhenwa.keySplit') : profile.apiKey}
          onChange={(event) => update({ apiKey: event.target.value })}
          onBlur={(event) => { if (!separate && !onboarding) update({ apiKey: event.target.value }, true) }}
          placeholder={placeholder ?? 'sk-...'}
          showLabel={t('apiSettingsTab.showApiKey')}
          hideLabel={t('apiSettingsTab.hideApiKey')}
          className={SETTING_INPUT_CLASS}
        />
      </div>
      {(onboarding || splitSupported) && (
        <button
          type="button"
          aria-label={onboarding ? undefined : t('mhenwa.keyAdvanced')}
          aria-controls={advancedId}
          aria-expanded={advanced}
          className="inline-flex items-center gap-1 text-xs font-normal text-fg-muted hover:text-fg"
          onClick={() => setAdvanced(!advanced)}
        >
          <ChevronDownIcon className={advanced ? 'h-4 w-4' : 'h-4 w-4 -rotate-90'} />
          {t('mhenwa.advanced')}
        </button>
      )}
      {advanced && (
        <div id={advancedId} className="space-y-4">
          {splitSupported && fields.map((field) => (
            <div key={profile.id + field.name}>
              <span className="mb-1.5 block text-sm text-fg-secondary">{field.label}</span>
              <PasswordInput
                aria-label={field.label}
                autoComplete="off"
                value={profile[field.name] ?? ''}
                onChange={(event) => update({ [field.name]: event.target.value })}
                onBlur={(event) => { if (!onboarding) update({ [field.name]: event.target.value }, true) }}
                placeholder={t('mhenwa.keyFallback')}
                showLabel={field.show}
                hideLabel={field.hide}
                className={SETTING_INPUT_CLASS}
              />
            </div>
          ))}
          {children}
        </div>
      )}
    </div>
  )
}
