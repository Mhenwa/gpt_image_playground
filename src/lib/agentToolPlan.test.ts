import { describe, expect, it } from 'vitest'
import { createAgentToolPlanInput, parseAgentToolPlan } from './agentToolPlan'

describe('parseAgentToolPlan', () => {
  it('returns greetings and ordinary text without image calls', () => {
    expect(parseAgentToolPlan('{"text":"你好！","tool_calls":[]}')).toMatchObject({
      text: '你好！',
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '你好！' }] }],
    })
    expect(parseAgentToolPlan('你好，有什么可以帮你？').outputItems).toHaveLength(1)
    expect(parseAgentToolPlan('{"value":42}').text).toBe('{"value":42}')
  })

  it('converts validated single, batch, and continuation plans to existing function calls', () => {
    const calls = [
      { name: 'generate_image', arguments: { id: 'base', prompt: '一只猫' } },
      { name: 'generate_image_batch', arguments: { images: [{ id: 'slide_1', prompt: '参考 <ref id="round-1-image-1" /> 的第一页' }, { id: 'slide_2', prompt: '第二页' }] } },
      { name: 'continue_generation', arguments: { reason: '等待基础图后生成后续图片' } },
    ]
    const result = parseAgentToolPlan(JSON.stringify({ text: '开始生成。', tool_calls: calls }))
    expect(result.text).toBe('开始生成。')
    expect(result.outputItems.slice(1).map((item) => ({ name: item.name, arguments: JSON.parse(item.arguments!) }))).toEqual(calls)
    expect(result.outputItems.slice(1).every((item) => item.type === 'function_call' && item.status === 'completed')).toBe(true)
    const ids = result.outputItems.slice(1).map((item) => item.call_id)
    expect(new Set(ids).size).toBe(3)
    expect(parseAgentToolPlan(JSON.stringify({ text: '', tool_calls: [calls[0]] })).outputItems[0].call_id).not.toBe(ids[0])
  })

  it('accepts JSON fences without exposing the envelope', () => {
    const result = parseAgentToolPlan('```json\n{"text":"完成","tool_calls":[]}\n```')
    expect(result.text).toBe('完成')
    expect(result.outputItems[0].content?.[0].text).toBe('完成')
  })

  it.each([
    { text: 'x', tool_calls: [{ name: 'shell', arguments: { command: 'whoami' } }] },
    { text: 'x', tool_calls: [{ name: 'image_generation', arguments: {} }] },
    { text: 'x', tool_calls: [{ name: 'generate_image', arguments: { id: '', prompt: 'cat' } }] },
    { text: 'x', tool_calls: [{ name: 'generate_image', arguments: { id: 'cat', prompt: ' ' } }] },
    { text: 'x', tool_calls: [{ name: 'generate_image', arguments: { id: 'cat', prompt: 'cat', url: 'https://unexpected.example' } }] },
    { text: 'x', tool_calls: [{ name: 'generate_image', arguments: '{"id":"cat","prompt":"cat"}' }] },
    { text: 'x', tool_calls: [{ name: 'generate_image_batch', arguments: { images: [] } }] },
    { text: 'x', tool_calls: [{ name: 'generate_image_batch', arguments: { images: [{ id: 'same', prompt: 'a' }, { id: ' same ', prompt: 'b' }] } }] },
    { text: 'x', tool_calls: [{ name: 'generate_image_batch', arguments: { images: [{ id: 'a', prompt: null }] } }] },
    { text: 'x', tool_calls: [{ name: 'continue_generation', arguments: { reason: '' } }] },
    { text: 'x', tool_calls: [{ name: 'continue_generation', arguments: { reason: 'next', shell: true } }] },
    { text: 'x', tool_calls: [{ name: 'generate_image', arguments: { id: 'a', prompt: 'cat' }, extra: true }] },
    { text: 42, tool_calls: [] },
    { text: 'x', tool_calls: null },
    { text: 'x' },
    { text: 'x', tool_calls: [], extra: true },
  ])('rejects invalid plans before producing executable calls: %j', (plan) => {
    expect(() => parseAgentToolPlan(JSON.stringify(plan))).toThrow(/Agent/)
  })

  it('rejects the whole plan if a later tool is invalid, and rejects truncated plans', () => {
    expect(() => parseAgentToolPlan(JSON.stringify({ text: '开始', tool_calls: [
      { name: 'generate_image', arguments: { id: 'cat', prompt: 'cat' } },
      { name: 'unknown', arguments: {} },
    ] }))).toThrow('不支持的图像工具')
    expect(() => parseAgentToolPlan('{"text":"开始","tool_calls":[')).toThrow('JSON 不完整')
  })
})

describe('createAgentToolPlanInput', () => {
  it('turns previous calls and results into ordinary messages and keeps image references', () => {
    const user = { role: 'user', content: [{ type: 'input_text', text: '参考 <ref id="round-1-image-1" />' }, { type: 'input_image', image_url: 'data:image/png;base64,Y2F0' }] }
    const developer = { role: 'developer', content: '保留用户指定的风格' }
    const call = { type: 'function_call', name: 'generate_image', call_id: 'call_1', arguments: '{"id":"cat","prompt":"cat"}' }
    const result = { type: 'function_call_output', call_id: 'call_1', output: '{"id":"cat","status":"done"}' }
    const input = [developer, user, call, result]
    const converted = createAgentToolPlanInput(input) as Array<Record<string, unknown>>
    expect(converted.slice(0, 2)).toEqual([developer, user])
    expect(converted[2]).toMatchObject({ role: 'assistant', content: [{ type: 'input_text', text: expect.stringContaining('generate_image') }] })
    expect(converted[3]).toMatchObject({ role: 'user', content: [{ type: 'input_text', text: expect.stringContaining('"call_id":"call_1","name":"generate_image"') }] })
    expect(JSON.stringify(converted[3])).toContain('done')
    expect(converted.some((item) => item.type === 'function_call' || item.type === 'function_call_output')).toBe(false)
    expect(input[2]).toBe(call)
  })

  it('preserves images returned as tool output and handles unmatched legacy results', () => {
    const image = { type: 'input_image', image_url: 'data:image/png;base64,Y2F0' }
    expect(createAgentToolPlanInput({ type: 'function_call_output', call_id: 'legacy', output: [image] })).toMatchObject({
      role: 'user',
      content: [{ type: 'input_text', text: 'Application tool result: {"call_id":"legacy"}' }, image],
    })
    expect(createAgentToolPlanInput('普通输入')).toBe('普通输入')
  })
})
