import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultOpenAIProfile, DEFAULT_SETTINGS, getAgentImageApiProfile, getAgentTextApiProfile, importCustomProviderSettingsFromJson, mergePresetImportedSettings, normalizeSettings } from './apiProfiles'
import { callAgentConversationTitleApi, callAgentResponsesApi, callBatchImageSingle, parseBatchImageCallArguments, type AgentApiPartialImage } from './agentApi'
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

describe('parseBatchImageCallArguments', () => {
  it('trims ids and prompts, fills missing ids, and skips empty prompts', () => {
    expect(parseBatchImageCallArguments(JSON.stringify({ images: [
      { id: ' hero ', prompt: ' first prompt ' },
      { id: '   ', prompt: 'blank id' },
      { prompt: 'missing id' },
      { id: 'skipped', prompt: '   ' },
    ] }))).toEqual([
      { id: 'hero', prompt: 'first prompt' },
      { id: 'image_2', prompt: 'blank id' },
      { id: 'image_3', prompt: 'missing id' },
    ])
  })

  it('makes duplicate and colliding ids deterministically unique', () => {
    const args = JSON.stringify({ images: [
      { id: 'same', prompt: 'one' },
      { id: ' same ', prompt: 'two' },
      { id: 'same_2', prompt: 'three' },
      { id: 'same', prompt: 'four' },
    ] })

    expect(parseBatchImageCallArguments(args)).toEqual([
      { id: 'same', prompt: 'one' },
      { id: 'same_2', prompt: 'two' },
      { id: 'same_2_2', prompt: 'three' },
      { id: 'same_3', prompt: 'four' },
    ])
    expect(parseBatchImageCallArguments(args)).toEqual(parseBatchImageCallArguments(args))
  })
})

describe('callBatchImageSingle', () => {
  afterEach(() => {
    vi.restoreAllMocks()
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
    expect(result.image?.dataUrl).toBe(`data:image/png;base64,${image}`)
    expect(completed).toHaveBeenCalledTimes(1)
  })

  it('reports the image tool error without a misleading streaming hint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      error: { message: "Tool choice 'required' must be specified with 'tools' parameter." },
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }))

    const result = await callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS,
      batchItemId: 'image_1',
      prompt: 'prompt',
      referenceImageDataUrls: [],
    })

    expect(result).toMatchObject({
      batchItemId: 'image_1',
      image: null,
      error: "Tool choice 'required' must be specified with 'tools' parameter.\n提示：当前使用的 API 可能未正确转发图像生成工具，请尝试更换支持该工具的接口或模型。",
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('callAgentResponsesApi', () => {
  afterEach(() => {
    vi.restoreAllMocks()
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
    expect(result.images[0].dataUrl).toBe(`data:image/png;base64,${image}`)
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

  it('streams Agent text and requests configured partial images', async () => {
    const streamBody = [
      'data: {"type":"response.output_text.delta","delta":"Hel"}',
      '',
      'data: {"type":"response.output_text.delta","delta":"lo"}',
      '',
      'data: {"type":"response.completed","response":{"id":"resp_1","output":[{"type":"message","content":[{"type":"output_text","text":"Hello"}]},{"type":"image_generation_call","id":"ig_1","result":"ZmluYWw=","size":"1024x1024"}]}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const textDeltas: string[] = []
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
      streamPartialImages: 2,
      reasoningEffort: 'xhigh',
      imageGenerationModel: 'gpt-image-2.5-flare',
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
      onTextDelta: (delta) => textDeltas.push(delta),
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.stream).toBe(true)
    expect(body.reasoning).toEqual({ effort: 'xhigh' })
    expect(body.tools[0].model).toBe('gpt-image-2.5-flare')
    expect(body.tools[0].partial_images).toBe(2)
    expect(textDeltas).toEqual(['Hel', 'lo'])
    expect(result).toMatchObject({
      responseId: 'resp_1',
      text: 'Hello',
      images: [{ toolCallId: 'ig_1', dataUrl: 'data:image/png;base64,ZmluYWw=' }],
    })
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
      profile: textProfile,
      imageProfile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.model).toBe('gpt-6.1-sol')
    expect(body.tools[0].model).toBe('gpt-image-2.5')
  })

  it('reports failed image output item without aborting the ongoing stream', async () => {
    const streamBody = [
      'data: {"type":"response.output_item.added","item":{"id":"ig_fail","type":"image_generation_call","status":"in_progress"},"output_index":0}',
      '',
      'data: {"type":"response.output_item.done","item":{"id":"ig_fail","type":"image_generation_call","status":"failed","error":{"message":"safety rejected"}},"output_index":0}',
      '',
      'data: {"type":"response.output_text.delta","delta":"已跳过失败图片"}',
      '',
      'data: {"type":"response.completed","response":{"id":"resp_1","output":[{"id":"ig_fail","type":"image_generation_call","status":"failed","error":{"message":"safety rejected"}},{"type":"message","content":[{"type":"output_text","text":"已跳过失败图片"}]}]}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const failures: Array<{ toolCallId: string; error: string }> = []
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
      onImageToolFailed: (event) => {
        failures.push(event)
      },
    })

    expect(failures).toEqual([{ toolCallId: 'ig_fail', error: 'safety rejected' }])
    expect(result).toMatchObject({
      responseId: 'resp_1',
      text: '已跳过失败图片',
      images: [],
    })
    expect(result.rawResponsePayload).toContain('resp_1')
  })

  it('passes mask data to the Agent image tool', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: 'OK' }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'edit' }] }],
      maskDataUrl: 'data:image/png;base64,bWFzaw==',
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools[0].input_image_mask).toEqual({ image_url: 'data:image/png;base64,bWFzaw==' })
  })

  it('requires resolution in Agent prompts and omits the Codex CLI size parameter', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      codexCli: true,
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: { ...DEFAULT_PARAMS, size: '1024x1024' },
      input: 'prompt',
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools[0].size).toBeUndefined()
    expect(body.instructions).toContain('Start every image prompt with exactly "Generate at 1024x1024 resolution." followed by a space.')
  })

  it('extracts image_generation results from base64 object fields', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'image_generation_call',
        id: 'ig_base64',
        result: { base64: 'ZmlsZQ==' },
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    expect(result.images).toEqual([{
      toolCallId: 'ig_base64',
      dataUrl: 'data:image/png;base64,ZmlsZQ==',
      actualParams: {},
    }])
  })

  it('stops reading a stream when the caller aborts after output starts', async () => {
    const streamBody = [
      'data: {"type":"response.output_text.delta","delta":"Hel"}',
      '',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(streamBody))
        controller.close()
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const textDeltas: string[] = []
    const abortController = new AbortController()
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
    })

    await expect(callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
      signal: abortController.signal,
      onTextDelta: (delta) => {
        textDeltas.push(delta)
        abortController.abort()
      },
    })).rejects.toMatchObject({ name: 'AbortError' })

    expect(textDeltas).toEqual(['Hel'])
  })

  it('generates a short conversation title without image tools', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: '<title>生成猫咪头像</title>' }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
      reasoningEffort: 'max',
    })

    const title = await callAgentConversationTitleApi({
      settings: DEFAULT_SETTINGS,
      profile,
      prompt: '帮我生成一张橘猫头像，要赛博朋克风格',
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.instructions).toContain('<title>short title</title>')
    expect(body.reasoning).toEqual({ effort: 'max' })
    expect(body.max_output_tokens).toBeUndefined()
    expect(body.tools).toBeUndefined()
    expect(body.stream).toBeUndefined()
    expect(body.input[0].content[0].text).toContain('帮我生成一张橘猫头像，要赛博朋克风格')
    expect(title).toBe('生成猫咪头像')
  })

  it('requests web search and applies citations', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      id: 'resp_search',
      output: [
        {
          type: 'web_search_call',
          id: 'ws_1',
          status: 'completed',
          action: { type: 'search', query: 'OpenAI web search docs' },
        },
        {
          type: 'message',
          content: [{
            type: 'output_text',
            text: 'See OpenAI docs.',
            annotations: [{
              type: 'url_citation',
              start_index: 4,
              end_index: 15,
              url: 'https://platform.openai.com/docs',
              title: 'OpenAI Docs',
            }],
          }],
        },
      ],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    const result = await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentWebSearch: true },
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools).toEqual(expect.arrayContaining([{ type: 'web_search' }]))
    expect(result.text).toBe('See [OpenAI docs](https://platform.openai.com/docs).')
    expect(result.outputItems?.[0]).toMatchObject({ type: 'web_search_call', status: 'completed' })
  })

  it('injects configurable math formatting instructions', async () => {
    const createResponse = () => new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: 'OK' }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => createResponse())
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    let body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.instructions).toContain('## Math formatting')
    expect(body.instructions).toContain('Use `$...$` for inline formulas.')

    await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentMathFormattingPrompt: false },
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    body = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(body.instructions).not.toContain('## Math formatting')
  })

  it("does not duplicate the assistant message item when response.completed lacks an item id", async () => {
    // `response.completed` can repeat the streamed item without id; it should merge, not append.
    const itemId = "msg_abc123"
    const streamBody = [
      `data: {"type":"response.created","response":{"id":"resp_1","output":[]}}`,
      ``,
      `data: {"type":"response.output_item.added","item":{"id":"${itemId}","type":"message","status":"in_progress","content":[],"role":"assistant"}}`,
      ``,
      `data: {"type":"response.output_text.delta","delta":"hi","item_id":"${itemId}"}`,
      ``,
      `data: {"type":"response.output_text.delta","delta":"!","item_id":"${itemId}"}`,
      ``,
      `data: {"type":"response.output_item.done","item":{"id":"${itemId}","type":"message","status":"completed","content":[{"type":"output_text","text":"hi!"}],"role":"assistant"}}`,
      ``,
      `data: {"type":"response.completed","response":{"id":"resp_1","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi!"}]}]}}`,
      ``,
      `data: [DONE]`,
      ``,
    ].join("\n")
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }))
    const outputItemSnapshots: number[] = []
    const profile = createDefaultOpenAIProfile({
      apiKey: "test-key",
      apiMode: "responses",
      streamImages: true,
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      onOutputItems: (items) => outputItemSnapshots.push(items.length),
    })

    const messageItems = (result.outputItems ?? []).filter((item) => item.type === "message")
    expect(messageItems).toHaveLength(1)
    expect(result.text).toBe("hi!")
    expect(outputItemSnapshots[outputItemSnapshots.length - 1]).toBe(1)
  })
})

describe('JSON image tool plan compatibility', () => {
  afterEach(() => {
    vi.restoreAllMocks()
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
      imageProfile: getAgentImageApiProfile(settings)!,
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
