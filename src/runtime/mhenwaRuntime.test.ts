import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultOpenAIProfile, DEFAULT_RESPONSES_MODEL } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'

vi.mock('../lib/db', async () => (await import('../test/storeTestHarness')).dbMock)
vi.mock('../providers/registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/registry')>(),
  ...(await import('../test/storeTestHarness')).registryMock,
}))
vi.mock('../providers/fal', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/fal')>(),
  ...(await import('../test/storeTestHarness')).falMock,
}))
vi.mock('../lib/transparentImage', async () => (await import('../test/storeTestHarness')).transparentImageMock)
vi.mock('../lib/agentApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/agentApi')>(),
  ...(await import('../test/storeTestHarness')).agentApiMock,
}))
vi.mock('../lib/browserNotification', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/browserNotification')>(),
  ...(await import('../test/storeTestHarness')).browserNotificationMock,
}))

import { getAllImageIds, putImage } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { callAgentResponsesApi } from '../lib/agentApi'
import { retryTask, submitTask, retryAgentMessage, stopAgentResponse, submitAgentMessage, useStore } from '../store'
import { agentConversation, deferred, imageA, resetStoreTestState, task } from '../test/storeTestHarness'

import { getTaskApiProfile } from '../store/helpers'

beforeEach(async () => {
  await resetStoreTestState()
})

afterEach(async () => {
  await resetStoreTestState()
})


describe('unified service submission', () => {
  const profile = createDefaultOpenAIProfile({
    id: 'unified-service', name: 'Shared service', apiKey: 'shared-test-key',
    baseUrl: 'https://shared.example.test/v1', streamImages: false,
    usage: {
      gallery: { apiMode: 'responses', model: 'gallery-image' },
      agent: { mode: 'hybrid', textModel: 'chat-model', imageModel: 'agent-image' },
    },
  })

  beforeEach(async () => {
    vi.mocked(callImageApi).mockReset().mockResolvedValue({ images: ['data:image/png;base64,1024x1024'], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    vi.mocked(callAgentResponsesApi).mockReset()
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      prompt: '你好', appMode: 'agent', inputImages: [], maskDraft: null, params: { ...DEFAULT_PARAMS },
      tasks: [], agentConversations: [agentConversation()], activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null, reusedTaskApiProfileId: null, reusedTaskApiProfileMissing: false,
      streamPreviews: {}, streamPreviewSlots: {}, showToast: vi.fn(),
    })
  })

  it('sends plain chat using the text model without submitting an image task', async () => {
    vi.mocked(callAgentResponsesApi).mockResolvedValue({ text: '你好', images: [], outputItems: [] })
    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    const request = vi.mocked(callAgentResponsesApi).mock.calls[0][0]
    expect(request.profile).toMatchObject({ model: 'chat-model', apiMode: 'responses', apiKey: 'shared-test-key' })
    expect(request.profile.imageGenerationModel).toBe('agent-image')
    expect(request.settings).toMatchObject({ model: 'chat-model', apiMode: 'responses', agentApiConfigMode: 'hybrid' })
    expect(callImageApi).not.toHaveBeenCalled()
    expect(useStore.getState().tasks).toEqual([])
  })


  it('uses separate credentials for a mixed-mode conversation and its image tool without requiring a common key', async () => {
    const split = { ...profile, apiKey: '', imageApiKey: 'image-test-key', textApiKey: 'text-test-key' }
    useStore.setState({ settings: normalizeSettings({ profiles: [split], activeProfileId: split.id }) })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'split-image', arguments: JSON.stringify({ id: 'split-output', prompt: 'A cat' }) }] })
      .mockResolvedValue({ text: '已生成', images: [], outputItems: [] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].profile.apiKey).toBe('text-test-key')
    expect(vi.mocked(callImageApi).mock.calls[0][0].settings.apiKey).toBe('image-test-key')
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(useStore.getState().settings.profiles[0]).toMatchObject({ apiKey: '', imageApiKey: 'image-test-key', textApiKey: 'text-test-key' })
  })


  it('selects the correct credential when retrying legacy image and native Agent tasks', () => {
    const legacy = createDefaultOpenAIProfile({ id: 'legacy-split', apiKey: '', imageApiKey: 'image-test-key', textApiKey: 'text-test-key' })
    const settings = normalizeSettings({ profiles: [legacy], activeProfileId: legacy.id })
    expect(getTaskApiProfile(settings, task({ apiProfileId: legacy.id, apiMode: 'images' }))?.apiKey).toBe('image-test-key')
    expect(getTaskApiProfile(settings, task({ apiProfileId: legacy.id, apiMode: 'responses', agentConversationId: 'conversation-a' }))?.apiKey).toBe('text-test-key')
    expect(getTaskApiProfile(settings, task({ apiProfileId: legacy.id, apiMode: 'responses' }))?.apiKey).toBe('image-test-key')
  })


  it('keeps the image credential for Responses gallery retries and the text credential for native Agent retries', () => {
    const split = { ...profile, apiKey: '', imageApiKey: 'image-test-key', textApiKey: 'text-test-key' }
    const settings = normalizeSettings({ profiles: [split], activeProfileId: split.id })
    const galleryTask = task({ apiProfileId: split.id, apiMode: 'responses', apiResponsesModel: 'gallery-responses', apiModel: 'gpt-image-2' })
    expect(getTaskApiProfile(settings, galleryTask)).toMatchObject({ apiKey: 'image-test-key', model: 'gallery-responses', imageGenerationModel: 'gpt-image-2' })
    expect(getTaskApiProfile(settings, { ...galleryTask, agentConversationId: 'conversation-a' })?.apiKey).toBe('text-test-key')
  })


  it('executes a mixed-mode image function with the Agent image model, not the Responses gallery defaults', async () => {
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'call-image', arguments: JSON.stringify({ id: 'image-one', prompt: 'A cat' }) }] })
      .mockResolvedValue({ text: '已生成', images: [], outputItems: [] })
    await submitAgentMessage()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const imageRequest = vi.mocked(callImageApi).mock.calls[0][0]
    expect(imageRequest.settings).toMatchObject({ apiMode: 'images', model: 'agent-image', apiKey: 'shared-test-key' })
    expect(imageRequest.settings.profiles.find((item) => item.id === profile.id)?.usage).toBeUndefined()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0]).toMatchObject({ apiMode: 'images', apiModel: 'agent-image' })
    expect(useStore.getState().settings.profiles[0].usage?.gallery?.model).toBe('gallery-image')
  })


  it('uses default hidden Agent params for mixed-mode image calls without clearing Gallery compression or rewriting history', async () => {
    const historic = task({
      id: 'historic-compression',
      params: { ...DEFAULT_PARAMS, output_format: 'jpeg', output_compression: 35, moderation: 'low' },
      actualParams: { output_compression: 40, moderation: 'low' },
    })
    useStore.setState({ params: { ...historic.params }, tasks: [historic] })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'call-hidden-params', arguments: JSON.stringify({ id: 'image-one', prompt: 'A cat' }) }] })
      .mockResolvedValue({ text: '已生成', images: [], outputItems: [] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params).toMatchObject({ moderation: 'auto', output_compression: null })
    expect(vi.mocked(callImageApi).mock.calls[0][0].params).toMatchObject({ moderation: 'auto', output_compression: null, output_format: 'jpeg' })
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0].params).toMatchObject({ moderation: 'auto', output_compression: null })
    expect(useStore.getState().params.output_compression).toBe(35)
    expect(useStore.getState().tasks.find((item) => item.id === historic.id)).toMatchObject({
      params: { output_compression: 35, moderation: 'low' },
      actualParams: { output_compression: 40, moderation: 'low' },
    })
  })


  it('uses default hidden Agent params for native Responses image tools', async () => {
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [{ ...profile, usage: { ...profile.usage, agent: { ...profile.usage?.agent, mode: 'native' } } }], activeProfileId: profile.id }),
      params: { ...DEFAULT_PARAMS, output_format: 'webp', output_compression: 35, moderation: 'low' },
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValue({ text: '你好', images: [], outputItems: [] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params).toMatchObject({ moderation: 'auto', output_compression: null, output_format: 'webp' })
    expect(useStore.getState().params.output_compression).toBe(35)
  })


  it('retains Gallery JPEG compression while submitting default moderation', async () => {
    useStore.setState({
      appMode: 'gallery',
      params: { ...DEFAULT_PARAMS, output_format: 'jpeg', output_compression: 35, moderation: 'low' },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    expect(vi.mocked(callImageApi).mock.calls[0][0].params).toMatchObject({ moderation: 'auto', output_compression: 35, output_format: 'jpeg' })
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0].params).toMatchObject({ moderation: 'auto', output_compression: 35 })
  })


  it.each(['agent', 'gallery'] as const)('uses %s defaults when retrying an old JPEG task without rewriting its metadata', async (sourceMode) => {
    const historic = task({
      id: 'historic-retry',
      sourceMode,
      status: 'error',
      params: { ...DEFAULT_PARAMS, output_format: 'jpeg', output_compression: 35, moderation: 'low' },
      actualParams: { output_compression: 40, moderation: 'low' },
    })
    useStore.setState({ tasks: [historic] })

    await retryTask(historic)
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const output_compression = sourceMode === 'agent' ? null : 35
    expect(vi.mocked(callImageApi).mock.calls[0][0].params).toMatchObject({ moderation: 'auto', output_compression, output_format: 'jpeg' })
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0].params).toMatchObject({ moderation: 'auto', output_compression })
    expect(useStore.getState().tasks.find((item) => item.id === historic.id)).toMatchObject({
      params: { output_compression: 35, moderation: 'low' },
      actualParams: { output_compression: 40, moderation: 'low' },
    })
  })


  it('retains the submitted model/protocol for queued image tasks after defaults change', () => {
    const resolved = getTaskApiProfile(useStore.getState().settings, task({ apiProfileId: profile.id, apiMode: 'images', apiModel: 'submitted-image' }))
    expect(resolved).toMatchObject({ apiMode: 'images', model: 'submitted-image', apiKey: 'shared-test-key' })
    expect(resolved?.usage).toBeUndefined()
  })


  it.each(['hybrid', 'off'] as const)('recovers a native task with a text mainline even after Agent is changed to %s', (mode) => {
    const updated = { ...profile, usage: { ...profile.usage, agent: { ...profile.usage?.agent, mode } } }
    const settings = normalizeSettings({ profiles: [updated], activeProfileId: profile.id })
    const historic = task({ apiProfileId: profile.id, agentConversationId: 'conversation-a', apiMode: 'responses', apiModel: 'submitted-image', apiResponsesModel: 'submitted-chat' })
    expect(getTaskApiProfile(settings, historic)).toMatchObject({ apiMode: 'responses', model: 'submitted-chat', imageGenerationModel: 'submitted-image' })
    expect(getTaskApiProfile(settings, { ...historic, apiResponsesModel: undefined })).toMatchObject({ apiMode: 'responses', model: 'chat-model', imageGenerationModel: 'submitted-image' })
    expect(settings.profiles[0].usage?.agent?.mode).toBe(mode)
  })
})

describe('JSON Agent planning lifecycle', () => {
  const profile = createDefaultOpenAIProfile({
    id: 'json-agent', apiKey: 'test-key', agentToolFormat: 'json', streamImages: false,
    usage: {
      gallery: { apiMode: 'images', model: 'image-model' },
      agent: { mode: 'hybrid', textModel: 'chat-model', imageModel: 'image-model' },
    },
  })

  beforeEach(async () => {
    vi.mocked(callImageApi).mockReset().mockResolvedValue({ images: ['data:image/png;base64,1024x1024'], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    vi.mocked(callAgentResponsesApi).mockReset()
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      prompt: '生成一张猫娘图片', appMode: 'agent', inputImages: [], maskDraft: null, params: { ...DEFAULT_PARAMS },
      tasks: [], agentConversations: [agentConversation()], activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null, reusedTaskApiProfileId: null, reusedTaskApiProfileMissing: false,
      streamPreviews: {}, streamPreviewSlots: {}, showToast: vi.fn(),
    })
  })

  it('publishes a completed image before the final non-streamed response and stops a continuation-only plan', async () => {
    const response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '开始生成。', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'image-call', arguments: JSON.stringify({ id: 'cat', prompt: 'A catgirl' }) }] })
      .mockImplementationOnce(() => response.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(2))
    const conversation = useStore.getState().agentConversations[0]
    const completedTask = useStore.getState().tasks[0]
    expect(conversation.rounds[0].status).toBe('running')
    expect(completedTask.status).toBe('done')
    expect(conversation.messages.find((message) => message.role === 'assistant')).toMatchObject({ content: '开始生成。', outputTaskIds: [completedTask.id] })
    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].profile.streamImages).toBe(false)
    response.resolve({ text: '', images: [], outputItems: [{ type: 'function_call', name: 'continue_generation', call_id: 'empty-continue', arguments: JSON.stringify({ reason: '继续生成' }) }] })

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(2)
    expect(callImageApi).toHaveBeenCalledTimes(1)
    const output = useStore.getState().agentConversations[0].rounds[0].responseOutput
    expect(output?.find((item) => item.type === 'function_call_output' && item.call_id === 'empty-continue')).toMatchObject({ output: JSON.stringify({ status: 'stopped', reason: 'No image tool work in this response' }) })
  })


  it('ends a continuation-only plan without starting an image or another response', async () => {
    vi.mocked(callAgentResponsesApi).mockResolvedValue({ text: '', images: [], outputItems: [{ type: 'function_call', name: 'continue_generation', call_id: 'continue-alone', arguments: JSON.stringify({ reason: '再来一轮' }) }] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(callImageApi).not.toHaveBeenCalled()
    expect(useStore.getState().agentConversations[0].messages.find((message) => message.role === 'assistant')?.content).toContain('已停止自动续跑')
  })


  it('continues real dependent image work and supplies the first generated image as a reference', async () => {
    useStore.setState({ prompt: '生成角色基础图，再生成参考基础图的场景图' })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '先生成基础图。', images: [], outputItems: [
        { type: 'function_call', name: 'generate_image', call_id: 'base-call', arguments: JSON.stringify({ id: 'base', prompt: 'A catgirl' }) },
        { type: 'function_call', name: 'continue_generation', call_id: 'dependent-continue', arguments: JSON.stringify({ reason: '场景图依赖基础图' }) },
      ] })
      .mockResolvedValueOnce({ text: '再生成场景图。', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'scene-call', arguments: JSON.stringify({ id: 'scene', prompt: '参考 <ref id="round-1-image-1" /> 的角色场景图' }) }] })
      .mockResolvedValueOnce({ text: '两张图片已完成。', images: [], outputItems: [] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(3)
    expect(callImageApi).toHaveBeenCalledTimes(2)
    expect(vi.mocked(callImageApi).mock.calls[1][0].inputImageDataUrls).toEqual(['data:image/png;base64,1024x1024'])
    expect(useStore.getState().tasks.every((item) => item.status === 'done')).toBe(true)
    expect(useStore.getState().agentConversations[0].messages.find((message) => message.role === 'assistant')).toMatchObject({ content: '先生成基础图。\n\n再生成场景图。\n\n两张图片已完成。', outputTaskIds: expect.any(Array) })
  })


  it('counts failed planning rounds and reserves the last response for text without running more images', async () => {
    useStore.setState({ settings: { ...useStore.getState().settings, agentMaxToolRounds: 2 } })
    vi.mocked(callImageApi).mockRejectedValue(new Error('upstream unavailable'))
    vi.mocked(callAgentResponsesApi).mockImplementation(async () => {
      const idx = vi.mocked(callAgentResponsesApi).mock.calls.length
      return { text: idx === 3 ? '生成失败，已停止重试。' : '', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: `retry-${idx}`, arguments: JSON.stringify({ id: `cat-${idx}`, prompt: 'A catgirl' }) }] }
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(3)
    expect(callImageApi).toHaveBeenCalledTimes(2)
    expect(useStore.getState().tasks).toHaveLength(2)
    expect(useStore.getState().tasks.every((item) => item.status === 'error')).toBe(true)
    expect(JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[2][0].input)).toContain('tool_calls: []')
    const conversation = useStore.getState().agentConversations[0]
    expect(conversation.messages.find((message) => message.role === 'assistant')?.content).toContain('已达到最大规划轮数（2）')
    expect(conversation.rounds[0].responseOutput?.find((item) => item.type === 'function_call_output' && item.call_id === 'retry-3')).toMatchObject({ output: JSON.stringify({ status: 'stopped', reason: 'Image tool budget exhausted' }) })
  })


  it('allows a final text response after the image budget is exhausted', async () => {
    useStore.setState({ settings: { ...useStore.getState().settings, agentMaxToolRounds: 1 } })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'budget-image', arguments: JSON.stringify({ id: 'cat', prompt: 'A catgirl' }) }] })
      .mockResolvedValueOnce({ text: '图片已生成，请查看。', images: [], outputItems: [] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(2)
    expect(callImageApi).toHaveBeenCalledTimes(1)
    expect(useStore.getState().agentConversations[0].messages.find((message) => message.role === 'assistant')?.content).toContain('图片已生成，请查看。')
  })


  it('keeps a completed image when the pending final response is cancelled and ignores late tool calls', async () => {
    const response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '开始生成。', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'image-before-stop', arguments: JSON.stringify({ id: 'cat', prompt: 'A catgirl' }) }] })
      .mockImplementationOnce(() => response.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(2))
    stopAgentResponse('conversation-a')
    response.resolve({ text: '不应显示', images: [], outputItems: [{ type: 'function_call', name: 'generate_image', call_id: 'late-image', arguments: JSON.stringify({ id: 'late', prompt: 'Another catgirl' }) }] })
    await response.promise
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'error', error: '已停止生成。' }))
    expect(callImageApi).toHaveBeenCalledTimes(1)
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(2)
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0].status).toBe('done')
    expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).not.toContain('late-image')
    expect(useStore.getState().agentConversations[0].messages.find((message) => message.role === 'assistant')?.content).not.toContain('不应显示')
  })
})

describe('agent conversation creation', () => {
  beforeEach(() => {
    useStore.setState({
      appMode: 'agent',
      prompt: '',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      agentInputDrafts: {},
      agentConversations: [],
      activeAgentConversationId: null,
      agentSidebarCollapsed: false,
      agentMobileSidebarOpen: false,
      agentEditingRoundId: null,
    })
  })

  it('preserves an unsent active draft and starts a blank conversation', () => {
    const latestEmpty = agentConversation({ id: 'latest-empty', createdAt: 2_000, updatedAt: 2_000 })
    useStore.setState({
      agentConversations: [latestEmpty],
      activeAgentConversationId: latestEmpty.id,
      prompt: '还没有发送的内容',
      inputImages: [{ id: 'draft-image', dataUrl: 'data:image/png;base64,draft' }],
    })

    const id = useStore.getState().createAgentConversation()

    const state = useStore.getState()
    expect(id).not.toBe(latestEmpty.id)
    expect(state.agentConversations).toHaveLength(2)
    expect(state.activeAgentConversationId).toBe(id)
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.agentInputDrafts[latestEmpty.id]).toMatchObject({
      prompt: '还没有发送的内容',
      inputImages: [{ id: 'draft-image' }],
    })
  })


  it.each([false, true])('preserves desktop collapse %s and closes the mobile drawer after creating or selecting a chat', (collapsed) => {
    const current = agentConversation({ id: 'current', createdAt: 1, updatedAt: 1 })
    useStore.setState({
      agentConversations: [current], activeAgentConversationId: current.id,
      agentSidebarCollapsed: collapsed, agentMobileSidebarOpen: true,
    })
    const id = useStore.getState().createAgentConversation()
    expect(useStore.getState().agentSidebarCollapsed).toBe(collapsed)
    expect(useStore.getState().agentMobileSidebarOpen).toBe(false)
    useStore.getState().setAgentMobileSidebarOpen(true)
    useStore.getState().setActiveAgentConversationId(id)
    expect(useStore.getState().agentSidebarCollapsed).toBe(collapsed)
    expect(useStore.getState().agentMobileSidebarOpen).toBe(false)
  })


  it('does not reuse an inactive empty conversation with a saved draft', () => {
    const olderEmpty = agentConversation({ id: 'older-empty', createdAt: 1_000, updatedAt: 1_000 })
    const latestEmpty = agentConversation({ id: 'latest-empty', createdAt: 2_000, updatedAt: 2_000 })
    useStore.setState({
      agentConversations: [olderEmpty, latestEmpty],
      activeAgentConversationId: olderEmpty.id,
      agentInputDrafts: {
        [latestEmpty.id]: { prompt: '保留草稿', inputImages: [], maskDraft: null, maskEditorImageId: null },
      },
    })

    const id = useStore.getState().createAgentConversation()

    expect(id).not.toBe(latestEmpty.id)
    expect(useStore.getState().prompt).toBe('')
    expect(useStore.getState().agentInputDrafts[latestEmpty.id].prompt).toBe('保留草稿')
  })
})

describe('task deletion', () => {
  beforeEach(() => {
    const profile = createDefaultOpenAIProfile({ apiKey: 'test-key' })
    useStore.setState({ appMode: 'gallery', settings: normalizeSettings({ profiles: [profile] }), prompt: 'image', inputImages: [] })
  })

  it('keeps incomplete download previews in memory and persists only the final image', async () => {
    const { callImageApi } = await import('../providers/registry')
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      opts.onPartialImage?.({ image: 'data:image/png;base64,unfinished', partialImageIndex: 1, previewOnly: true })
      return request.promise
    })
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks[0]
    expect(useStore.getState().streamPreviewSlots[runningTask.id]?.['1']).toContain('unfinished')
    expect(await getAllImageIds()).toEqual([])

    request.resolve({ images: ['data:image/png;base64,aW1hZ2U='] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0].outputImages).toHaveLength(1)
    expect(await getAllImageIds()).toHaveLength(1)
    expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
  })
})

describe('agent built-in image tool failure', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
    streamImages: true,
  })

  beforeEach(async () => {
    vi.mocked(callAgentResponsesApi).mockReset()
    vi.mocked(callImageApi).mockReset()
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        streamImages: true,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      prompt: '画一张图',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      appMode: 'agent',
      tasks: [],
      streamPreviews: {},
      streamPreviewSlots: {},
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: null,
        rounds: [],
        messages: [],
      })],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      showToast: vi.fn(),
    })
  })

  it('uses one preview slot per native image tool and does not persist unfinished bytes', async () => {
    const request = deferred<void>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImagePartialImage?.({
        toolCallId: 'ig-preview',
        image: 'data:image/png;base64,unfinished',
        partialImageIndex: 1,
        previewOnly: true,
      })
      await request.promise
      throw new Error('stopped test response')
    })

    const submission = submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('running'))
    const runningTask = useStore.getState().tasks[0]
    await vi.waitFor(() => expect(useStore.getState().streamPreviewSlots[runningTask.id]).toEqual({
      '0': 'data:image/png;base64,unfinished',
    }))
    expect(await getAllImageIds()).toEqual([])
    request.resolve()
    await submission
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))
    expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
  })
})

describe('agent assistant regeneration', () => {
  const responsesProfile = createDefaultOpenAIProfile({ id: 'openai-responses', apiKey: 'openai-key', apiMode: 'responses' })
  let response: ReturnType<typeof deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>>

  beforeEach(async () => {
    response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        alwaysShowRetryButton: false,
      }),
      appMode: 'agent',
      activeAgentConversationId: 'conversation-a',
      params: { ...DEFAULT_PARAMS, n: 4 },
      agentEditingRoundId: 'round-a',
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [{
            id: 'round-a',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-a',
            assistantMessageId: 'assistant-a',
            prompt: '画一只猫',
            inputImageIds: [imageA.id],
            outputTaskIds: [],
            status: 'done',
            error: null,
            createdAt: 1,
            finishedAt: 2,
          }],
          messages: [
            { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', inputImageIds: [imageA.id], createdAt: 1 },
            { id: 'assistant-a', role: 'assistant', content: '已完成。', roundId: 'round-a', createdAt: 2 },
          ],
        }),
      ],
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
    await putImage(imageA)
    vi.mocked(callAgentResponsesApi).mockImplementation(() => response.promise)
  })

  afterEach(async () => {
    response.resolve({
      text: '已完成。',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '已完成。' }] }],
      responseId: 'response-regenerated',
    })
    await response.promise
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })

  it('resets hidden params for Agent regeneration but preserves shared Gallery compression', async () => {
    useStore.setState({ params: { ...DEFAULT_PARAMS, output_format: 'jpeg', output_compression: 35, moderation: 'low' } })

    await retryAgentMessage('conversation-a', 'round-a', 'assistant')
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params).toMatchObject({ moderation: 'auto', output_compression: null, output_format: 'jpeg' })
    expect(useStore.getState().params.output_compression).toBe(35)
  })
})
