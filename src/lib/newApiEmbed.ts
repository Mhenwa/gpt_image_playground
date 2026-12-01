import type { StateStorage } from 'zustand/middleware'
import type { AppSettings } from '../types'
import { createDefaultOpenAIProfile, normalizeSettings } from './apiProfiles'

export interface NewApiEmbedContext {
  parentOrigin: string
  nonce: string
}

export interface NewApiEmbedConfig {
  apiKey: string
  baseUrl: string
  userId: string
}

let embeddedDatabaseName: string | null = null

export function isNewApiEmbedRequested(search = window.location.search) {
  return new URLSearchParams(search).get('newapi_embed') === '1'
}

export function getNewApiEmbedContext(
  search = window.location.search,
  embedded = window.parent !== window,
  configuredOrigins: string = import.meta.env.VITE_NEWAPI_PARENT_ORIGINS ?? '',
  development = import.meta.env.DEV,
): NewApiEmbedContext {
  const params = new URLSearchParams(search)
  const parentOrigin = params.get('parent_origin') ?? ''
  const nonce = params.get('embed_nonce') ?? ''
  if (!isNewApiEmbedRequested(search) || !embedded || !/^[a-zA-Z0-9_-]{20,128}$/.test(nonce)) {
    throw new Error('内嵌配置无效，请从中转站重新打开生图站。')
  }
  let parent: URL
  try {
    parent = new URL(parentOrigin)
  } catch {
    throw new Error('内嵌页面来源无效，请从中转站重新打开生图站。')
  }
  const allowedOrigins = ['https://api.mhenwa.cc', 'https://apihk.mhenwa.cc', ...configuredOrigins.split(',').map((origin) => origin.trim())]
  const loopback = development && ['localhost', '127.0.0.1', '[::1]'].includes(parent.hostname)
    && ['http:', 'https:'].includes(parent.protocol)
  const trusted = parent.protocol === 'https:' && allowedOrigins.includes(parentOrigin)
  if (parent.origin !== parentOrigin || (!trusted && !loopback)) {
    throw new Error('此中转站不在生图站允许的内嵌来源中，请联系管理员。')
  }
  return { parentOrigin, nonce }
}

export function createNewApiEmbedStorage(embedded = isNewApiEmbedRequested()): StateStorage {
  if (!embedded) return window.localStorage
  // iframe 的 Zustand state 已在内存中；不读取或写入独立站的设置和密钥。
  return { getItem: () => null, setItem: () => {}, removeItem: () => {} }
}

export function setNewApiEmbedScope(context: NewApiEmbedContext, userId: string) {
  embeddedDatabaseName = `gpt-image-playground:newapi:${encodeURIComponent(context.parentOrigin)}:${userId}`
}

export function clearNewApiEmbedScope() {
  embeddedDatabaseName = null
}

export function getPlaygroundDatabaseName() {
  if (!isNewApiEmbedRequested()) return 'gpt-image-playground'
  if (!embeddedDatabaseName) throw new Error('请先完成中转站账户配置。')
  return embeddedDatabaseName
}

export function buildNewApiEmbedSettings(settings: AppSettings, config: NewApiEmbedConfig) {
  const profile = createDefaultOpenAIProfile({
    id: 'newapi-embedded-session',
    name: 'playgroud/GPT生图站',
    provider: 'openai',
    apiKey: config.apiKey,
    imageApiKey: undefined,
    textApiKey: undefined,
    baseUrl: config.baseUrl,
    apiMode: 'images',
    model: 'gpt-image-2',
    imageGenerationModel: 'gpt-image-2',
    apiProxy: false,
    codexCli: false,
    streamImages: false,
    responseFormatB64Json: true,
    usage: {
      gallery: { apiMode: 'images', model: 'gpt-image-2' },
      agent: { mode: 'hybrid', textModel: 'gpt-6-sol', imageModel: 'gpt-image-2' },
    },
  })
  return normalizeSettings({
    ...settings,
    profiles: [...settings.profiles.filter((item) => item.id !== profile.id), profile],
    activeProfileId: profile.id,
    agentApiConfigMode: 'hybrid',
    agentTextProfileId: profile.id,
    agentImageProfileId: profile.id,
  })
}

export function startNewApiEmbed(
  context: NewApiEmbedContext,
  apply: (config: NewApiEmbedConfig, signal: AbortSignal) => Promise<void>,
  onError: (message: string) => void,
) {
  const controller = new AbortController()
  let state: 'waiting' | 'configuring' | 'configured' | 'closed' = 'waiting'
  const send = (type: 'ready' | 'configured') => window.parent.postMessage({
    type: `newapi-playground:${type}`, version: 1, nonce: context.nonce,
  }, context.parentOrigin)
  const stop = () => {
    state = 'closed'
    controller.abort()
    window.clearTimeout(timeout)
    window.removeEventListener('message', receive)
  }
  const receive = (event: MessageEvent<unknown>) => {
    if (state === 'closed' || event.source !== window.parent || event.origin !== context.parentOrigin) return
    const data = event.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) return
    const message = data as Record<string, unknown>
    if (message.version !== 1 || message.nonce !== context.nonce) return
    if (message.type === 'newapi-playground:hello') {
      send(state === 'configured' ? 'configured' : 'ready')
      return
    }
    if (message.type !== 'newapi-playground:configure') return
    if (typeof message.apiKey !== 'string' || !/^sk-[\x21-\x7e]{1,512}$/.test(message.apiKey)
      || typeof message.userId !== 'string' || !/^[1-9]\d{0,19}$/.test(message.userId)
      || typeof message.baseUrl !== 'string') return
    let base: URL
    try {
      base = new URL(message.baseUrl)
    } catch {
      return
    }
    const allowedApiOrigin = base.origin === context.parentOrigin
      || (context.parentOrigin === 'https://apihk.mhenwa.cc' && base.origin === 'https://api.mhenwa.cc')
    if (!allowedApiOrigin || base.username || base.password || base.search || base.hash
      || !/^(?:\/[a-zA-Z0-9._~-]+)*\/v1\/?$/.test(base.pathname)) return
    if (state === 'configured') {
      send('configured')
      return
    }
    if (state === 'configuring') return
    state = 'configuring'
    void apply({ apiKey: message.apiKey, baseUrl: base.href.replace(/\/$/, ''), userId: message.userId }, controller.signal)
      .then(() => {
        if (controller.signal.aborted) return
        state = 'configured'
        window.clearTimeout(timeout)
        send('configured')
      })
      .catch(() => {
        if (controller.signal.aborted) return
        stop()
        onError('无法初始化内嵌生图站，请重新打开后重试。')
      })
  }
  const timeout = window.setTimeout(() => {
    stop()
    onError('连接中转站超时，请重新打开生图站后重试。')
  }, 15000)
  window.addEventListener('message', receive)
  send('ready')
  return stop
}
