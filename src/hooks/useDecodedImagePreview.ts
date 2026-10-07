import { useEffect, useState } from 'react'

/** 保留上一张可解码的预览，避免图片前缀尚不足以解码时闪白。 */
export function useDecodedImagePreview(src: string, key: string) {
  const [preview, setPreview] = useState({ src: '', key: '' })

  useEffect(() => {
    if (!src) {
      setPreview({ src: '', key })
      return
    }

    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (!cancelled) setPreview({ src, key })
    }
    image.src = src

    return () => {
      cancelled = true
      image.onload = null
    }
  }, [src, key])

  return preview.key === key ? preview.src : ''
}
