import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentMessage, AgentRound } from '../../types'
import { useStore } from '../../store'
import { getPageScroller } from '../../lib/pageScroll'

interface UseAgentViewportOptions {
  conversationId: string | null
  activeMessages: AgentMessage[]
  activeRounds: AgentRound[]
}

export function useAgentViewport({ conversationId, activeMessages, activeRounds }: UseAgentViewportOptions) {
  const appMode = useStore((s) => s.appMode)
  const agentScrollToBottomAfterSubmit = useStore((s) => s.settings.agentScrollToBottomAfterSubmit)

  const bottomSentinelRef = useRef<HTMLDivElement>(null)
  const autoScrollStateRef = useRef<{ conversationId: string | null; lastUserMessageSignature: string | null }>({
    conversationId: null,
    lastUserMessageSignature: null,
  })
  const [isScrolledToBottom, setIsScrolledToBottom] = useState(true)

  const updateIsScrolledToBottom = useCallback(() => {
    const sentinel = bottomSentinelRef.current
    if (appMode !== 'agent' || !sentinel) {
      setIsScrolledToBottom(true)
      return
    }

    const viewportHeight = window.visualViewport?.height ?? window.innerHeight
    setIsScrolledToBottom(sentinel.getBoundingClientRect().top <= viewportHeight + 24)
  }, [appMode])

  const scrollToAgentBottom = useCallback(() => {
    // 超出可滚动范围时浏览器会停在底部
    getPageScroller().scrollTo({ top: Number.MAX_SAFE_INTEGER, behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (appMode !== 'agent') return
    const handleScroll = updateIsScrolledToBottom
    const initialFrame = window.requestAnimationFrame(updateIsScrolledToBottom)
    const visualViewport = window.visualViewport
    const scroller = getPageScroller()
    scroller.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('resize', updateIsScrolledToBottom)
    visualViewport?.addEventListener('resize', updateIsScrolledToBottom)

    return () => {
      window.cancelAnimationFrame(initialFrame)
      scroller.removeEventListener('scroll', handleScroll)
      window.removeEventListener('resize', updateIsScrolledToBottom)
      visualViewport?.removeEventListener('resize', updateIsScrolledToBottom)
    }
  }, [appMode, updateIsScrolledToBottom])

  useEffect(() => {
    const lastMessage = activeMessages[activeMessages.length - 1] ?? null
    const lastUserMessageSignature = lastMessage?.role === 'user'
      ? `${lastMessage.id}:${lastMessage.createdAt}:${lastMessage.content}`
      : null
    const previous = autoScrollStateRef.current
    const shouldScroll = appMode === 'agent'
      && agentScrollToBottomAfterSubmit
      && previous.conversationId === conversationId
      && lastMessage?.role === 'user'
      && lastUserMessageSignature != null
      && previous.lastUserMessageSignature !== lastUserMessageSignature

    autoScrollStateRef.current = { conversationId, lastUserMessageSignature }
    if (!shouldScroll) return

    const frame = window.requestAnimationFrame(() => {
      scrollToAgentBottom()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeMessages, agentScrollToBottomAfterSubmit, appMode, conversationId, scrollToAgentBottom])

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateIsScrolledToBottom)
    return () => window.cancelAnimationFrame(frame)
  }, [activeMessages, activeRounds, updateIsScrolledToBottom])

  return {
    bottomSentinelRef,
    isScrolledToBottom,
    scrollToAgentBottom,
  }
}
