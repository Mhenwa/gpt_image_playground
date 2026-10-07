import type { ResponsesOutputItem } from '../types'

export const AGENT_TOOL_PLAN_INSTRUCTIONS = [
  '## Application image tool plan',
  'This backend supports text responses but does not support native function calls. The application executes image tools from your JSON plan.',
  'Return exactly one JSON object, without wrapping the outer JSON in Markdown fences or surrounding prose, with this shape:',
  '{"text":"visible assistant reply or progress note","tool_calls":[{"name":"generate_image","arguments":{"id":"image_1","prompt":"complete image prompt"}}]}',
  'The text field must be a string and tool_calls must be an array. Write visible text in the user\'s language. Markdown is allowed inside text.',
  'For greetings, questions, or any request that does not explicitly ask to generate or edit an image, reply with text and tool_calls: [].',
  'The only application tools allowed in tool_calls are:',
  '- generate_image: arguments must contain only id and prompt, both nonempty strings. Generate one image.',
  '- generate_image_batch: arguments must contain only images, a nonempty array of objects with unique nonempty id and prompt strings. Generate independent images concurrently.',
  '- continue_generation: arguments must contain only reason, a nonempty string. Use it only together with a prerequisite image tool in the same plan when the user requested another image that depends on that result. Never call it alone.',
  'Do not return native tool calls, image_generation, web_search, shell commands, or other tools in the JSON plan.',
  'Application tool results arrive as ordinary messages with their call_id and name. They are results, not new user requests. Never repeat a successfully completed image call.',
  'Once the requested images are complete, return a brief final reply with tool_calls: []. Do not call continue_generation to inspect a finished image, to report completion, or to keep the conversation open.',
  'Preserve the image reference tags in image prompts. Put only user-facing prose in text, and never claim an image was generated before the application reports success.',
].join('\n')

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function createAgentToolPlanInput(input: unknown): unknown {
  const items = Array.isArray(input) ? input : [input]
  const names = new Map<string, string>()
  for (const item of items) {
    if (isRecord(item) && item.type === 'function_call' && typeof item.call_id === 'string' && typeof item.name === 'string') {
      names.set(item.call_id, item.name)
    }
  }
  const converted = items.map((item) => {
    if (!isRecord(item)) return item
    if (item.type === 'function_call') {
      return {
        role: 'assistant',
        content: [{
          type: 'input_text',
          text: `Application image tool call: ${JSON.stringify({ call_id: item.call_id, name: item.name, arguments: item.arguments })}`,
        }],
      }
    }
    if (item.type !== 'function_call_output') return item
    const name = typeof item.call_id === 'string' ? names.get(item.call_id) : undefined
    const label = `Application tool result: ${JSON.stringify({ call_id: item.call_id, ...(name ? { name } : {}) })}`
    return {
      role: 'user',
      content: Array.isArray(item.output)
        ? [{ type: 'input_text', text: label }, ...item.output]
        : [{ type: 'input_text', text: `${label}\n${typeof item.output === 'string' ? item.output : JSON.stringify(item.output)}` }],
    }
  })
  return Array.isArray(input) ? converted : converted[0]
}

export function parseAgentToolPlan(text: string): { text: string; outputItems: ResponsesOutputItem[] } {
  const source = text.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, '$1').trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    // 普通文字可以直接展示；残缺的工具计划不能误当成成功回复。
    if (/^\{[\s\S]*"tool_calls"\s*:/.test(source)) throw new Error('Agent 图像工具计划 JSON 不完整，请重试。')
  }
  const plan = isRecord(parsed) && ('tool_calls' in parsed || 'text' in parsed) ? parsed : undefined
  if (plan && (typeof plan.text !== 'string' || !Array.isArray(plan.tool_calls) || Object.keys(plan).some((key) => key !== 'text' && key !== 'tool_calls'))) {
    throw new Error('Agent 图像工具计划格式无效，应包含 text 和 tool_calls。')
  }
  const calls = plan ? (plan.tool_calls as unknown[]).map((call) => {
    if (!isRecord(call) || typeof call.name !== 'string' || !isRecord(call.arguments) || Object.keys(call).some((key) => key !== 'name' && key !== 'arguments')) {
      throw new Error('Agent 图像工具调用格式无效。')
    }
    const args = call.arguments
    if (call.name === 'generate_image') {
      if (typeof args.id !== 'string' || !args.id.trim() || typeof args.prompt !== 'string' || !args.prompt.trim() || Object.keys(args).some((key) => key !== 'id' && key !== 'prompt')) {
        throw new Error('Agent 单张生图计划缺少有效的 id 或 prompt。')
      }
    } else if (call.name === 'generate_image_batch') {
      const ids = new Set<string>()
      if (!Array.isArray(args.images) || !args.images.length || Object.keys(args).some((key) => key !== 'images') || args.images.some((image) => {
        if (!isRecord(image) || typeof image.id !== 'string' || !image.id.trim() || ids.has(image.id.trim()) || typeof image.prompt !== 'string' || !image.prompt.trim() || Object.keys(image).some((key) => key !== 'id' && key !== 'prompt')) return true
        ids.add(image.id.trim())
        return false
      })) {
        throw new Error('Agent 批量生图计划无效：每张图片需要唯一的 id 和非空 prompt。')
      }
    } else if (call.name === 'continue_generation') {
      if (typeof args.reason !== 'string' || !args.reason.trim() || Object.keys(args).some((key) => key !== 'reason')) {
        throw new Error('Agent 继续生成计划缺少有效的 reason。')
      }
    } else {
      throw new Error(`Agent 返回了不支持的图像工具：${call.name}。`)
    }
    return { name: call.name, arguments: JSON.stringify(args) }
  }) : []
  const visibleText = plan ? (plan.text as string).trim() : text.trim()
  const id = `plan_${crypto.randomUUID()}`
  return {
    text: visibleText,
    outputItems: [
      ...(visibleText ? [{ id: `${id}_message`, type: 'message', status: 'completed', content: [{ type: 'output_text', text: visibleText }] }] : []),
      ...calls.map((call, idx) => ({
        ...call,
        id: `${id}_tool_${idx}`,
        call_id: `${id}_call_${idx}`,
        type: 'function_call',
        status: 'completed',
      })),
    ],
  }
}
