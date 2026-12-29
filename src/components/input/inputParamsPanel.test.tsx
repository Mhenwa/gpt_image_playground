// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../../types'
import { createDefaultOpenAIProfile, getActiveApiProfile, normalizeSettings } from '../../providers'
import { resolveImageSpec } from '../../domain/image'
import { useStore } from '../../store'
import InputParamsPanel from './inputParamsPanel'

describe('simplified image input parameters', () => {
  let root: Root
  let container: HTMLDivElement
  const service = createDefaultOpenAIProfile({
    usage: { gallery: { model: 'gpt-image-2', apiMode: 'images' }, agent: { mode: 'hybrid', textModel: 'gpt-6-sol', imageModel: 'gpt-image-2' } },
  })
  const settings = normalizeSettings({ profiles: [service] })
  const profile = getActiveApiProfile(settings)

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  const render = (output_format: 'jpeg' | 'png' | 'webp' = 'png', agent = false) => {
    const params = { ...DEFAULT_PARAMS, output_format, output_compression: 25 }
    useStore.setState({ settings, params, appMode: agent ? 'agent' : 'gallery' })
    act(() => root.render(
      <InputParamsPanel
        spec={resolveImageSpec(settings, profile, params, { agent })}
        activeProfile={profile} modelGroups={[]} canSwitchProfile={!agent}
        onModelChange={vi.fn()} onOpenSettings={vi.fn()} onOpenSizePicker={vi.fn()}
        showBatch={false} batchEnabled={false} batchPromptCount={0}
      />,
    ))
    const more = [...container.querySelectorAll('button')].find((item) => item.textContent?.startsWith('更多'))!
    act(() => more.click())
  }

  it('hides gallery moderation while preserving the other PNG controls', () => {
    render()
    expect(container.textContent).not.toContain('审核')
    expect(container.textContent).toContain('背景')
    expect(container.querySelector('button[aria-label="选择生成模型"]')).not.toBeNull()
  })

  it('keeps gallery JPEG compression editable', () => {
    render('jpeg')
    expect(container.textContent).not.toContain('审核')
    expect(container.querySelector<HTMLInputElement>('input[aria-label="压缩率"]')?.disabled).toBe(false)
  })

  it.each(['png', 'jpeg', 'webp'] as const)('hides Agent moderation and compression for %s without hiding its two model selectors', (output_format) => {
    render(output_format, true)
    expect(container.textContent).not.toContain('审核')
    expect(container.textContent).not.toContain('压缩率')
    expect(container.querySelector('button[aria-label="选择对话模型"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="选择生图模型"]')).not.toBeNull()
    expect(useStore.getState().params.output_compression).toBe(25)
  })
})
