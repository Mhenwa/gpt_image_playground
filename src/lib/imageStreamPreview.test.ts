import { afterEach, describe, expect, it, vi } from 'vitest'
import { createImageStreamPreviewer, type ImageStreamPreview } from './imageStreamPreview'

afterEach(() => vi.useRealTimers())

describe('imageStreamPreview', () => {
  it('previews aligned prefixes while an image string is still arriving', () => {
    vi.useFakeTimers()
    const previews: ImageStreamPreview[] = []
    const parser = createImageStreamPreviewer('image/png', (preview) => previews.push(preview))
    const prefix = '{"data":[{"b64_json":"'
    const payload = 'A'.repeat(160 * 1024)
    parser.update(prefix.slice(0, 12))
    parser.update(prefix + payload.slice(0, 16 * 1024 + 3))
    expect(previews).toHaveLength(1)
    expect(previews[0]).toEqual({
      image: `data:image/png;base64,${payload.slice(0, 16 * 1024)}`,
      partialImageIndex: 0,
      previewOnly: true,
    })
    parser.update(prefix + payload.slice(0, 80 * 1024))
    expect(previews).toHaveLength(1)
    vi.advanceTimersByTime(250)
    parser.update(prefix + payload.slice(0, 80 * 1024 + 3))
    expect(previews).toHaveLength(2)
    expect(previews[1].image.split(',')[1]).toHaveLength(80 * 1024)
    parser.update(prefix + payload.slice(0, 81 * 1024) + '"}]}')
    expect(previews).toHaveLength(3)
    expect(previews[2].image.split(',')[1]).toHaveLength(81 * 1024)
  })

  it('keeps multiple images in their source order and ignores unrelated fields', () => {
    const previews: ImageStreamPreview[] = []
    const parser = createImageStreamPreviewer('image/png', (preview) => previews.push(preview))
    parser.update(JSON.stringify({
      api_key: 'A'.repeat(20 * 1024),
      text: '"b64_json":"' + 'A'.repeat(20 * 1024),
      data: [{ b64_json: 'AAAA' }, { base64: 'BBBB' }],
    }))
    expect(previews.map((preview) => preview.partialImageIndex)).toEqual([0, 1])
    expect(previews.map((preview) => preview.image)).toEqual(['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB'])
  })

  it('resets for separate SSE events and attaches preceding item metadata', () => {
    const previews: ImageStreamPreview[] = []
    const parser = createImageStreamPreviewer('image/png', (preview) => previews.push(preview))
    parser.update('{"type":"response.image_generation_call.partial_image","item_id":"ig_first","output_index":2,"partial_image_b64":"AAAA"}')
    parser.reset()
    parser.update('{"item_id":"ig_second","output_index":3,"partial_image_b64":"BBBB"}')
    expect(previews).toEqual([
      { image: 'data:image/png;base64,AAAA', partialImageIndex: 0, previewOnly: true, toolCallId: 'ig_first', outputIndex: 2 },
      { image: 'data:image/png;base64,BBBB', partialImageIndex: 0, previewOnly: true, toolCallId: 'ig_second', outputIndex: 3 },
    ])
  })

  it('accepts result strings with PNG, JPEG, GIF and WebP signatures', () => {
    const images = [
      btoa('\x89PNG\r\n\x1a\n' + '\0'.repeat(10)),
      btoa('\xff\xd8\xff\xe0' + '\0'.repeat(10)),
      btoa('GIF89a' + '\0'.repeat(10)),
      btoa('RIFF' + '\0'.repeat(4) + 'WEBP' + '\0'.repeat(10)),
    ]
    const previews: ImageStreamPreview[] = []
    const parser = createImageStreamPreviewer('image/png', (preview) => previews.push(preview))
    const source = JSON.stringify({ output: images.map((result, index) => ({
      id: `ig_${index}`,
      type: 'image_generation_call',
      result,
    })) })
    for (let length = 1; length <= source.length; length += 7) parser.update(source.slice(0, length))
    parser.update(source)
    expect(previews.map((preview) => preview.image.split(';')[0])).toEqual(['data:image/png', 'data:image/jpeg', 'data:image/gif', 'data:image/webp'])
    expect(previews.map((preview) => preview.toolCallId)).toEqual(['ig_0', 'ig_1', 'ig_2', 'ig_3'])
  })

  it('ignores ordinary result text even when it happens to contain only base64 characters', () => {
    const onPreview = vi.fn()
    const parser = createImageStreamPreviewer('image/png', onPreview)
    parser.update(JSON.stringify({ output: [{ result: 'A'.repeat(100 * 1024) }, { result: 'hello world' }] }))
    expect(onPreview).not.toHaveBeenCalled()
  })

  it('handles escaped slashes split across chunks and image data URL prefixes', () => {
    const previews: ImageStreamPreview[] = []
    const parser = createImageStreamPreviewer('image/png', (preview) => previews.push(preview))
    const value = `data:image/jpeg;base64,${btoa('\xff\xd8\xff\xe0' + '\0'.repeat(30))}`
    const source = JSON.stringify({ result: value }).replace(/\//g, '\\/')
    const slash = source.indexOf('\\/')
    parser.update(source.slice(0, slash + 1))
    parser.update(source.slice(0, slash + 2))
    parser.update(source)
    expect(previews).toHaveLength(1)
    expect(previews[0].image).toBe(value)
  })

  it('does not emit unfinished escape sequences and normalizes escaped whitespace', () => {
    const onPreview = vi.fn()
    const parser = createImageStreamPreviewer('image/png', onPreview)
    const prefix = '{"b64_json":"' + 'A'.repeat(16 * 1024)
    parser.update(prefix + '\\')
    expect(onPreview).toHaveBeenCalledOnce()
    parser.update(prefix + '\\nAAAA"}')
    expect(onPreview).toHaveBeenCalledTimes(2)
    expect(onPreview.mock.calls[1][0].image.split(',')[1]).toBe('A'.repeat(16 * 1024 + 4))
  })

  it('rejects invalid dedicated image fields and non-image data URLs', () => {
    const onPreview = vi.fn()
    const parser = createImageStreamPreviewer('image/png', onPreview)
    parser.update('{"base64":"sk-secret","result":"data:text/plain;base64,AAAA","b64_json":"AAAA=AAAA"}')
    expect(onPreview).not.toHaveBeenCalled()
  })
})
