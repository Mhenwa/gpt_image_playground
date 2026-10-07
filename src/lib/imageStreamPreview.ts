export interface ImageStreamPreview {
  image: string
  partialImageIndex?: number
  previewOnly: true
  toolCallId?: string
  outputIndex?: number
}

interface JsonFrame {
  kind: 'object' | 'array'
  expects: 'key' | 'colon' | 'value' | 'comma'
  key?: string
  id?: string
  idOffset?: number
  type?: string
}

interface ImageValue {
  key: string
  start: number
  end: number
  stage: 'initial' | 'header' | 'base64'
  prefix: string
  head: string
  mime: string
  length: number
  padded: boolean
  valid: boolean
  accepted: boolean
  index?: number
  emittedLength: number
  emittedAt: number
  toolCallId?: string
  outputIndex?: number
}

interface JsonString {
  key: string
  isKey: boolean
  value: string
  escape: boolean
  unicode: string | null
  frame?: JsonFrame
  image?: ImageValue
}

function getImageMime(head: string): string | undefined {
  const length = Math.floor(head.length / 4) * 4
  if (!length) return
  let bytes: string
  try {
    bytes = atob(head.slice(0, length))
  } catch {
    return
  }
  if (bytes.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (bytes.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (bytes.startsWith('GIF87a') || bytes.startsWith('GIF89a')) return 'image/gif'
  if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP') return 'image/webp'
}

/** 只扫描新增 JSON 字符；不完整图片只用于预览，不能作为最终结果持久化。 */
export function createImageStreamPreviewer(mime: string, onPreview: (preview: ImageStreamPreview) => void) {
  let offset = 0
  let imageIndex = 0
  let string: JsonString | null = null
  let primitive: { key: string; value: string } | null = null
  const frames: JsonFrame[] = []
  let toolId: { value: string; offset: number } | undefined
  let itemId: { value: string; offset: number } | undefined
  let outputIndex: number | undefined

  const acceptImage = (image: ImageValue) => {
    if (image.accepted || !image.valid) return
    image.accepted = true
    image.index = imageIndex++
  }

  const appendBase64 = (image: ImageValue, char: string) => {
    if (/\s/.test(char)) return
    if (!/[A-Za-z0-9+/=]/.test(char) || (image.padded && char !== '=')) {
      image.valid = false
      return
    }
    if (char === '=') {
      const remainder = image.length % 4
      if (image.padded ? remainder !== 3 : remainder !== 2 && remainder !== 3) {
        image.valid = false
        return
      }
      image.padded = true
    }
    image.length += 1
    if (image.head.length < 32) image.head += char
    if (image.key !== 'result') acceptImage(image)
    if (image.head.length <= 16 && image.head.length % 4 === 0) {
      const actualMime = getImageMime(image.head)
      if (actualMime) {
        image.mime = actualMime
        acceptImage(image)
      } else if (image.key === 'result' && image.head.length === 16) {
        image.valid = false
      }
    }
  }

  const appendImageChar = (image: ImageValue, char: string, end: number) => {
    image.end = end
    if (!image.valid) return
    if (image.stage === 'base64') {
      appendBase64(image, char)
      return
    }
    if (image.stage === 'initial') {
      if (!image.prefix && /\s/.test(char)) return
      image.prefix += char
      if ('data:'.startsWith(image.prefix.toLowerCase())) {
        if (image.prefix.length === 5) image.stage = 'header'
        return
      }
      image.stage = 'base64'
      for (const buffered of image.prefix) appendBase64(image, buffered)
      image.prefix = ''
      return
    }
    image.prefix += char
    if (image.prefix.length > 160) {
      image.valid = false
      return
    }
    if (char !== ',') return
    const header = /^data:(image\/[a-z0-9.+-]+);base64,$/i.exec(image.prefix)
    if (!header) {
      image.valid = false
      return
    }
    image.mime = header[1].toLowerCase()
    image.stage = 'base64'
    acceptImage(image)
  }

  const emitImage = (text: string, image: ImageValue, final: boolean) => {
    const length = Math.floor(image.length / 4) * 4
    if (!image.valid || !image.accepted || length <= image.emittedLength) return
    if (!final) {
      const threshold = image.emittedLength ? image.emittedLength + 64 * 1024 : 16 * 1024
      if (length < threshold || (image.emittedLength && Date.now() - image.emittedAt < 250)) return
    }
    // JSON 转义和空白只在真正输出预览时整理，避免每个网络块复制整张图片。
    let value = JSON.parse(`"${text.slice(image.start, image.end)}"`) as string
    value = value.trim()
    if (/^data:/i.test(value)) value = value.slice(value.indexOf(',') + 1)
    value = value.replace(/\s/g, '').slice(0, length)
    onPreview({
      image: `data:${image.mime};base64,${value}`,
      partialImageIndex: image.index,
      previewOnly: true,
      ...(image.toolCallId ? { toolCallId: image.toolCallId } : {}),
      ...(image.outputIndex !== undefined ? { outputIndex: image.outputIndex } : {}),
    })
    image.emittedLength = length
    image.emittedAt = Date.now()
  }

  const finishString = (text: string, token: JsonString) => {
    if (token.isKey) {
      if (token.frame) {
        token.frame.key = token.value
        token.frame.expects = 'colon'
      }
      return
    }
    if (token.image) {
      if (token.image.stage === 'initial') {
        for (const char of token.image.prefix) appendBase64(token.image, char)
      }
      emitImage(text, token.image, true)
    }
    if (token.key === 'item_id' && token.value) itemId = { value: token.value, offset }
    if (token.frame) {
      if (token.key === 'id') {
        token.frame.id = token.value
        token.frame.idOffset = offset
      }
      if (token.key === 'type') token.frame.type = token.value
      if (token.frame.type === 'image_generation_call' && token.frame.id) {
        toolId = { value: token.frame.id, offset: token.frame.idOffset ?? offset }
      }
      token.frame.expects = 'comma'
    }
  }

  const reset = () => {
    offset = 0
    imageIndex = 0
    string = null
    primitive = null
    frames.length = 0
    toolId = undefined
    itemId = undefined
    outputIndex = undefined
  }

  const update = (text: string) => {
    if (text.length < offset) reset()
    while (offset < text.length) {
      const char = text[offset++]
      if (string) {
        if (string.unicode !== null) {
          string.unicode += char
          if (string.unicode.length < 4) continue
          const decoded = /^[0-9a-f]{4}$/i.test(string.unicode)
            ? String.fromCharCode(parseInt(string.unicode, 16))
            : '\ufffd'
          string.unicode = null
          if (string.image) appendImageChar(string.image, decoded, offset)
          else if (string.value.length < 256) string.value += decoded
          continue
        }
        if (string.escape) {
          string.escape = false
          if (char === 'u') {
            string.unicode = ''
            continue
          }
          const decoded = ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[char] ?? char
          if (string.image) appendImageChar(string.image, decoded, offset)
          else if (string.value.length < 256) string.value += decoded
          continue
        }
        if (char === '\\') {
          string.escape = true
          continue
        }
        if (char === '"') {
          finishString(text, string)
          string = null
          continue
        }
        if (string.image) appendImageChar(string.image, char, offset)
        else if (string.value.length < 256) string.value += char
        continue
      }
      if (primitive) {
        if (!/[\s,}\]]/.test(char)) {
          if (primitive.value.length < 64) primitive.value += char
          continue
        }
        if (primitive.key === 'output_index' && /^\d+$/.test(primitive.value)) {
          outputIndex = Number(primitive.value)
        }
        primitive = null
      }
      const frame = frames[frames.length - 1]
      if (char === '"') {
        const isKey = frame?.kind === 'object' && frame.expects === 'key'
        const key = isKey ? '' : frame?.key ?? ''
        const image = !isKey && /^(?:b64_json|base64|partial_image_b64|result)$/.test(key)
        const recentId = itemId && (!toolId || itemId.offset > toolId.offset) ? itemId : toolId
        string = {
          key,
          isKey,
          value: '',
          escape: false,
          unicode: null,
          frame,
          ...(image ? {
            image: {
              key,
              start: offset,
              end: offset,
              stage: 'initial',
              prefix: '',
              head: '',
              mime,
              length: 0,
              padded: false,
              valid: true,
              accepted: false,
              emittedLength: 0,
              emittedAt: 0,
              toolCallId: recentId?.value,
              outputIndex,
            },
          } : {}),
        }
        continue
      }
      if (char === '{' || char === '[') {
        if (frame) frame.expects = 'comma'
        frames.push({ kind: char === '{' ? 'object' : 'array', expects: char === '{' ? 'key' : 'value' })
        continue
      }
      if (char === '}' || char === ']') {
        frames.pop()
        continue
      }
      if (char === ':' && frame) frame.expects = 'value'
      if (char === ',' && frame) frame.expects = frame.kind === 'object' ? 'key' : 'value'
      if (/\s/.test(char) || char === ':' || char === ',') continue
      primitive = { key: frame?.key ?? '', value: char }
      if (frame) frame.expects = 'comma'
    }
    if (string?.image) emitImage(text, string.image, false)
  }

  return { update, reset }
}
