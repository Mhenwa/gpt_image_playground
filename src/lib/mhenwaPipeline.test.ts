import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { callImageApi, createDefaultOpenAIProfile, createDefaultFalProfile, DEFAULT_SETTINGS, getAgentTextApiProfile, importCustomProviderSettingsFromJson, mergePresetImportedSettings, normalizeApiProfile, normalizeSettings, switchApiProfileProvider } from '../providers'
import { callAgentResponsesApi, callBatchImageSingle, type AgentApiPartialImage } from './agentApi'
import presetJson from '../../deploy/gpt-image-config.mhenwa.json?raw'

function createPausedImageResponse(body: string, split: number, contentType: string) {
  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(body.slice(0, split)))
      await paused
      controller.enqueue(encoder.encode(body.slice(split)))
      controller.close()
    },
  })
  return { response: new Response(stream, { headers: { 'Content-Type': contentType } }), release }
}


describe('Mhenwa progressive image requests', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('previews a base64 JSON image before the response body finishes downloading', async () => {
    const imageBase64 = 'A'.repeat(32 * 1024)
    const firstChunk = `{"data":[{"b64_json":"${imageBase64.slice(0, 20 * 1024)}`
    const secondChunk = `${imageBase64.slice(20 * 1024)}"}]}`
    let releaseBody!: () => void
    const bodyReady = new Promise<void>((resolve) => {
      releaseBody = resolve
    })
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(firstChunk))
        void bodyReady.then(() => {
          controller.enqueue(encoder.encode(secondChunk))
          controller.close()
        })
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const partials: Array<{ image: string; previewOnly?: boolean }> = []
    let completed = false
    const resultPromise = callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        streamImages: true,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          streamImages: true,
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onPartialImage: (partial) => {
        partials.push(partial)
      },
    })
    void resultPromise.then(() => {
      completed = true
    })

    await vi.waitFor(() => expect(partials.length).toBeGreaterThan(0))
    expect(partials[0].previewOnly).toBe(true)
    expect(completed).toBe(false)

    releaseBody()
    const result = await resultPromise
    expect(result.images).toEqual([`data:image/png;base64,${imageBase64}`])
  })

  it.each(['images', 'responses'] as const)('previews an unfinished %s SSE image event before its JSON closes', async (apiMode) => {
    const imageBase64 = 'iVBORw0KGgo' + 'A'.repeat(32 * 1024 - 11)
    const prefix = apiMode === 'images'
      ? 'data: {"type":"image_generation.completed","b64_json":"'
      : 'data: {"type":"response.completed","response":{"output":[{"id":"img-1","type":"image_generation_call","result":"'
    const suffix = apiMode === 'images' ? '"}\n\n' : '"}]}}\n\n'
    let releaseBody!: () => void
    const bodyReady = new Promise<void>((resolve) => {
      releaseBody = resolve
    })
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(prefix + imageBase64.slice(0, 20 * 1024)))
        void bodyReady.then(() => {
          controller.enqueue(encoder.encode(imageBase64.slice(20 * 1024) + suffix + 'data: [DONE]\n\n'))
          controller.close()
        })
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const onPartialImage = vi.fn()
    let completed = false
    const reading = callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiMode,
        apiKey: 'test-key',
        streamImages: true,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, apiMode, streamImages: true })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onPartialImage,
    })
    void reading.then(() => {
      completed = true
    })

    await vi.waitFor(() => expect(onPartialImage).toHaveBeenCalled())
    expect(onPartialImage.mock.calls[0][0]).toMatchObject({ previewOnly: true })
    expect(onPartialImage.mock.calls[0][0].image).toBe(`data:image/png;base64,${imageBase64.slice(0, 20 * 1024)}`)
    expect(completed).toBe(false)
    releaseBody()
    expect((await reading).images).toEqual([`data:image/png;base64,${imageBase64}`])
  })

  it('previews URL image bytes during a single download and keeps only the complete final result', async () => {
    const imageUrl = 'https://example.com/slow.png'
    let releaseBody!: () => void
    const bodyReady = new Promise<void>((resolve) => {
      releaseBody = resolve
    })
    const bytes = new Uint8Array(32 * 1024).fill(42)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 16 * 1024))
        void bodyReady.then(() => {
          controller.enqueue(bytes.slice(16 * 1024))
          controller.close()
        })
      },
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ url: imageUrl }] }), {
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(body, {
        headers: { 'Content-Type': 'image/png' },
      }))
    const onPartialImage = vi.fn()
    const reading = callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onPartialImage,
    })

    await vi.waitFor(() => expect(onPartialImage).toHaveBeenCalled())
    expect(onPartialImage.mock.calls[0][0]).toMatchObject({ previewOnly: true, requestIndex: 0 })
    expect(onPartialImage.mock.calls[0][0].image).toMatch(/^data:image\/png;base64,/)
    releaseBody()
    const result = await reading
    expect(fetchMock.mock.calls.filter(([url]) => url === imageUrl)).toHaveLength(1)
    expect(atob(result.images[0].split(',')[1])).toHaveLength(bytes.length)
    expect(result.rawImageUrls).toEqual([imageUrl])
  })

  it('uses the selected image model as the top-level Responses model through the New API proxy', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'image_generation_call', result: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        apiProxy: true,
        model: 'gpt-5.6-sol',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          apiMode: 'responses' as const,
          apiProxy: true,
          model: 'gpt-5.6-sol',
          imageGenerationModel: 'gpt-image-2.5',
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.model).toBe('gpt-image-2.5')
    expect(body.tools[0].model).toBe('gpt-image-2.5')
  })
})

describe('Mhenwa Agent and JSON tool plans', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('previews the received prefix of a large SSE result before the event finishes', async () => {
    const image = btoa('\x89PNG\r\n\x1a\n' + 'a'.repeat(32000))
    const body = `data: ${JSON.stringify({ type: 'response.completed', response: { output: [{ type: 'image_generation_call', id: 'ig_batch', result: image }] } })}\n\n`
    const download = createPausedImageResponse(body, body.indexOf(image) + 20000, 'text/event-stream')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(download.response)
    const partial = vi.fn()
    const completed = vi.fn()
    const request = callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS,
      batchItemId: 'image_1',
      prompt: 'prompt',
      referenceImageDataUrls: [],
      onPartialImage: partial,
      onImageToolCompleted: completed,
    })
    try {
      await vi.waitFor(() => expect(partial).toHaveBeenCalled())
      expect(partial.mock.calls[0][0]).toMatchObject({ previewOnly: true, image: `data:image/png;base64,${image.slice(0, 20000)}` })
      expect(completed).not.toHaveBeenCalled()
    } finally {
      download.release()
    }
    const result = await request
    expect(result.image && 'dataUrl' in result.image && result.image.dataUrl).toBe(`data:image/png;base64,${image}`)
    expect(completed).toHaveBeenCalledTimes(1)
  })

  it('awaits native image previews and uses the active tool id while the SSE event is incomplete', async () => {
    const image = btoa('\x89PNG\r\n\x1a\n' + 'a'.repeat(32000))
    const start = { type: 'response.output_item.added', output_index: 0, item: { type: 'image_generation_call', id: 'ig_native' } }
    // result 在 id 前，未完整解析时需要沿用已开始的工具 id。
    const done = { type: 'response.output_item.done', output_index: 0, item: { type: 'image_generation_call', result: image, id: 'ig_native' } }
    const body = `data: ${JSON.stringify(start)}\n\ndata: ${JSON.stringify(done)}\n\n`
    const download = createPausedImageResponse(body, body.indexOf(image) + 20000, 'text/event-stream')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(download.response)
    let releasePreview!: () => void
    const previewPending = new Promise<void>((resolve) => { releasePreview = resolve })
    const partial = vi.fn(async (_partial: AgentApiPartialImage) => { await previewPending })
    const completed = vi.fn()
    const request = callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS,
      input: 'prompt',
      onImagePartialImage: partial,
      onImageToolCompleted: completed,
    })
    try {
      await vi.waitFor(() => expect(partial).toHaveBeenCalledTimes(1))
      expect(partial.mock.calls[0][0]).toMatchObject({ toolCallId: 'ig_native', outputIndex: 0, previewOnly: true })
      download.release()
      await Promise.resolve()
      expect(completed).not.toHaveBeenCalled()
    } finally {
      download.release()
      releasePreview()
    }
    const result = await request
    expect(result.images).toMatchObject([{ toolCallId: 'ig_native', dataUrl: `data:image/png;base64,${image}` }])
    expect(completed).toHaveBeenCalledTimes(1)
  })

  it('previews native JSON image results even when streaming was disabled', async () => {
    const image = btoa('\x89PNG\r\n\x1a\n' + 'a'.repeat(32000))
    const body = JSON.stringify({ output: [{ type: 'image_generation_call', id: 'ig_json', result: image }] })
    const download = createPausedImageResponse(body, body.indexOf(image) + 20000, 'application/json')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(download.response)
    const partial = vi.fn()
    let settled = false
    const request = callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: false }),
      params: DEFAULT_PARAMS,
      input: 'prompt',
      onImagePartialImage: partial,
    }).then((result) => { settled = true; return result })
    try {
      await vi.waitFor(() => expect(partial).toHaveBeenCalled())
      expect(partial.mock.calls[0][0]).toMatchObject({ toolCallId: 'ig_json', previewOnly: true, image: `data:image/png;base64,${image.slice(0, 20000)}` })
      expect(settled).toBe(false)
    } finally {
      download.release()
    }
    const result = await request
    expect('dataUrl' in result.images[0] && result.images[0].dataUrl).toBe(`data:image/png;base64,${image}`)
  })

  it('keeps the native SSE request timeout active until the response is fully received', async () => {
    vi.useFakeTimers()
    try {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"response.created","response":{"id":"slow","output":[]}}\n\n'))
        },
      })
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }))
      const request = callAgentResponsesApi({
        settings: DEFAULT_SETTINGS,
        profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: true, timeout: 1 }),
        params: DEFAULT_PARAMS,
        input: 'prompt',
      })
      const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' })
      await vi.advanceTimersByTimeAsync(1000)
      await rejected
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the conversation model at the Responses level and sends the separate image model to the image tool', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      id: 'resp_model_split',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const textProfile = createDefaultOpenAIProfile({
      apiKey: 'text-key',
      apiMode: 'responses',
      model: 'gpt-6.1-sol',
      imageGenerationModel: 'wrong-text-image',
    })
    const imageProfile = createDefaultOpenAIProfile({
      apiKey: 'image-key',
      apiMode: 'images',
      model: 'gpt-image-2.5',
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile: { ...textProfile, imageGenerationModel: imageProfile.model },
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.model).toBe('gpt-6.1-sol')
    expect(body.tools[0].model).toBe('gpt-image-2.5')
  })

  it('sends greetings from the actual ChatGPT2API preset as text Responses without upstream image or function tools', async () => {
    const imported = importCustomProviderSettingsFromJson(presetJson, [], { deploymentConfig: true })
    const settings = normalizeSettings({ ...mergePresetImportedSettings(DEFAULT_SETTINGS, imported).settings, activeProfileId: 'mhenwa-chatgpt2api' })
    const profile = { ...getAgentTextApiProfile(settings)!, apiKey: 'chatgpt2api-test-key' }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      id: 'greeting',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"text":"你好！有什么可以帮你？","tool_calls":[]}' }] }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const result = await callAgentResponsesApi({
      settings,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: '你好' }] }],
    })
    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.model).toBe('gpt-5.6')
    expect(body.tools).toBeUndefined()
    expect(body.instructions).toContain('Application image tool plan')
    expect(body.instructions).toContain('tool_calls: []')
    expect(body.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: '你好' }] }])
    expect(result.text).toBe('你好！有什么可以帮你？')
    expect(result.images).toEqual([])
    expect(result.outputItems).toHaveLength(1)
    expect(result.outputItems?.[0].content?.[0].text).not.toContain('tool_calls')
  })

  it('returns single and batch calls for app execution and sends their results as text in the next round', async () => {
    const profile = createDefaultOpenAIProfile({ apiMode: 'responses', model: 'gpt-5.6', apiKey: 'second-key', agentToolFormat: 'json' })
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ text: '先生成基础图。', tool_calls: [
        { name: 'generate_image', arguments: { id: 'base', prompt: '橘猫' } },
        { name: 'continue_generation', arguments: { reason: '剩余图片参考基础图' } },
      ] }) }] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ text: '生成其余图片。', tool_calls: [{ name: 'generate_image_batch', arguments: { images: [
        { id: 'slide_2', prompt: '参考 <ref id="round-1-image-1" /> 的猫，第二页' },
        { id: 'slide_3', prompt: '参考 <ref id="round-1-image-1" /> 的猫，第三页' },
      ] } }] }) }] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const settings = { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' as const }
    const input = [{ role: 'user', content: [{ type: 'input_text', text: '生成三张统一风格的猫咪故事图' }] }]
    const first = await callAgentResponsesApi({ settings, profile, params: DEFAULT_PARAMS, input })
    const single = first.outputItems!.find((item) => item.name === 'generate_image')!
    const nextInput = [
      ...input,
      ...first.outputItems!,
      { type: 'function_call_output', call_id: single.call_id, output: '{"id":"base","status":"done"}' },
      { role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,Y2F0' }, { type: 'input_text', text: '<ref id="round-1-image-1" />' }] },
    ]
    const second = await callAgentResponsesApi({ settings, profile, params: DEFAULT_PARAMS, input: nextInput })
    const body = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(body.tools).toBeUndefined()
    expect(body.input.some((item: Record<string, unknown>) => item.type === 'function_call' || item.type === 'function_call_output')).toBe(false)
    expect(JSON.stringify(body.input)).toContain('Application tool result')
    expect(JSON.stringify(body.input)).toContain(single.call_id)
    expect(body.input[body.input.length - 1]).toEqual(nextInput[nextInput.length - 1])
    expect(JSON.parse(second.outputItems!.find((item) => item.name === 'generate_image_batch')!.arguments!).images).toHaveLength(2)
    expect(second.images).toEqual([])
  })

  it('hides streamed JSON until validation and publishes only visible text and converted function items', async () => {
    const plan = JSON.stringify({ text: '开始生成猫咪。', tool_calls: [{ name: 'generate_image', arguments: { id: 'cat', prompt: '一只橘猫' } }] })
    const events = [
      { type: 'response.created', response: { id: 'stream-plan', output: [] } },
      { type: 'response.output_item.added', item: { id: 'raw-msg', type: 'message', status: 'in_progress', content: [] } },
      { type: 'response.output_text.delta', delta: plan.slice(0, 25) },
      { type: 'response.output_text.delta', delta: plan.slice(25) },
      { type: 'response.completed', response: { id: 'stream-plan', output: [{ type: 'message', content: [{ type: 'output_text', text: plan }] }] } },
    ]
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n', {
      status: 200, headers: { 'Content-Type': 'text/event-stream' },
    }))
    const onTextDelta = vi.fn()
    const onOutputItems = vi.fn()
    const result = await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createDefaultOpenAIProfile({ apiMode: 'responses', apiKey: 'second-key', model: 'gpt-5.6', agentToolFormat: 'json', streamImages: true }),
      params: DEFAULT_PARAMS,
      input: '生成一只猫',
      onTextDelta,
      onOutputItems,
    })
    expect(onTextDelta.mock.calls).toEqual([['开始生成猫咪。']])
    expect(onOutputItems).toHaveBeenCalledTimes(1)
    expect(onOutputItems.mock.calls[0][0]).toEqual(result.outputItems)
    expect(result.outputItems?.map((item) => item.type)).toEqual(['message', 'function_call'])
    expect(JSON.parse(result.outputItems![1].arguments!)).toEqual({ id: 'cat', prompt: '一只橘猫' })
    expect(result.rawResponsePayload).toContain('stream-plan')
  })

  it('rejects a mixed invalid plan without publishing or executing any valid earlier calls', async () => {
    const plan = JSON.stringify({ text: '开始', tool_calls: [
      { name: 'generate_image', arguments: { id: 'cat', prompt: 'cat' } },
      { name: 'shell', arguments: { command: 'whoami' } },
    ] })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: plan }] }] } })}\n\n`, {
      status: 200, headers: { 'Content-Type': 'text/event-stream' },
    }))
    const onTextDelta = vi.fn()
    const onOutputItems = vi.fn()
    await expect(callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile: createDefaultOpenAIProfile({ apiMode: 'responses', agentToolFormat: 'json', streamImages: true }),
      params: DEFAULT_PARAMS,
      input: 'cat',
      onTextDelta,
      onOutputItems,
    })).rejects.toThrow('不支持的图像工具')
    expect(onTextDelta).not.toHaveBeenCalled()
    expect(onOutputItems).not.toHaveBeenCalled()
  })

  it('retains optional web search but omits function tools, and falls back to ordinary text', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ output: [
      { type: 'web_search_call', id: 'ws-json', status: 'completed' },
      { type: 'message', content: [{ type: 'output_text', text: '今天的查询结果。' }] },
    ] }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const result = await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentWebSearch: true },
      profile: createDefaultOpenAIProfile({ apiMode: 'responses', agentToolFormat: 'json' }),
      params: DEFAULT_PARAMS,
      input: '查询新闻',
    })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.tools).toEqual([{ type: 'web_search' }])
    expect(result.text).toBe('今天的查询结果。')
    expect(result.outputItems?.map((item) => item.type)).toEqual(['web_search_call', 'message'])
  })

  it('honors an abort during a buffered JSON stream without displaying partial content', async () => {
    const controller = new AbortController()
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"{\\"text\\":\\"hello"}\n\n'))
        setTimeout(() => controller.abort(), 10)
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    const onTextDelta = vi.fn()
    const onOutputItems = vi.fn()
    await expect(callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile: createDefaultOpenAIProfile({ apiMode: 'responses', agentToolFormat: 'json', streamImages: true }),
      params: DEFAULT_PARAMS,
      input: 'hello',
      signal: controller.signal,
      onTextDelta,
      onOutputItems,
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(onTextDelta).not.toHaveBeenCalled()
    expect(onOutputItems).not.toHaveBeenCalled()
  })
})

describe('Mhenwa presets and default stream settings', () => {
  const createConfig = (model: string, path: string) => ({
    customProviders: [{
      id: 'source-provider',
      name: 'Deployed Provider',
      submit: { path },
    }],
    profiles: [{
      id: 'source-profile',
      name: 'Deployed Profile',
      provider: 'source-provider',
      baseUrl: 'https://api.example.com/v1',
      apiKey: '',
      model,
      timeout: 300,
      apiMode: 'images' as const,
      codexCli: false,
      apiProxy: false,
    }],
  })

  it.each([false, true])('replaces a pristine default profile with legacy or current streaming default %s', (streamImages) => {
    const current = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ streamImages })] })
    const merged = mergePresetImportedSettings(current, createConfig('preset-model', 'generate')).settings

    expect(merged.profiles).toHaveLength(1)
    expect(merged.profiles[0]).toMatchObject({ id: 'source-profile', model: 'preset-model' })
    expect(merged.activeProfileId).toBe('source-profile')
  })

  it.each(['images', 'responses'] as const)('preserves explicitly disabled streaming in restored %s profiles and legacy settings', (apiMode) => {
    expect(createDefaultOpenAIProfile({ apiMode, streamImages: false }).streamImages).toBe(false)
    expect(normalizeApiProfile({ apiMode }).streamImages).toBe(true)
    expect(normalizeApiProfile({ apiMode, streamImages: false }).streamImages).toBe(false)
    expect(normalizeSettings({ apiMode, streamImages: false }).streamImages).toBe(false)
    expect(normalizeSettings({ profiles: [{ apiMode, streamImages: false }] }).profiles[0].streamImages).toBe(false)
  })

  it('enables streaming when switching to a new OpenAI provider draft and restores an explicitly disabled draft', () => {
    const newProfile = switchApiProfileProvider(createDefaultFalProfile(), 'openai')
    const original = createDefaultOpenAIProfile({ streamImages: false })
    const switched = switchApiProfileProvider(original, 'fal')

    expect(newProfile.streamImages).toBe(true)
    expect(switched.streamImages).toBe(false)
    expect(switchApiProfileProvider(switched, 'openai').streamImages).toBe(false)
    expect(normalizeApiProfile({ provider: 'fal', streamImages: true }).streamImages).toBe(false)
  })
})
