import type { StateStorage } from 'zustand/middleware'
import type { NewApiEmbedContext } from './newApiEmbed'

let embeddedDatabaseName: string | null = null

export function isNewApiEmbedRequested(search = typeof window === 'undefined' ? '' : window.location?.search ?? '') {
  return new URLSearchParams(search).get('newapi_embed') === '1'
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
