/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useChatActive } from './useChatActive'
import { useXMPPContext } from '../provider'
import { chatStore } from '../stores'
import { wrapper, createConversation, createMessage } from './renderStability.helpers'
import { getStorageScopeJid, setStorageScopeJid } from '../utils/storageScope'
import { UNCONFIRMED_DELIVERY_ERROR } from '../utils/xmppError'

// A retry the SDK refuses (an encrypted-source forward with no encryption) sends nothing, so the row stays failed.
describe('useChatActive retryMessage', () => {
  it('restores the failed status and rethrows when the resend is refused, and clears it when the resend succeeds', async () => {
    act(() => {
      chatStore.getState().addConversation(createConversation('bob@example.com'))
      chatStore.getState().addMessage(createMessage('bob@example.com', 'quote', { id: 'm1', isOutgoing: true }))
      chatStore.getState().updateMessage('bob@example.com', 'm1', { deliveryError: { text: 'Failed to send' } as never })
    })
    expect(chatStore.getState().getMessage('bob@example.com', 'm1')?.deliveryError).toBeDefined()
    const { result } = renderHook(() => ({ active: useChatActive(), ctx: useXMPPContext() }), { wrapper })
    const resend = vi.spyOn(result.current.ctx.client.messages, 'resendMessage').mockRejectedValueOnce(new Error('encryption required'))
    await expect(result.current.active.retryMessage('bob@example.com', 'm1')).rejects.toThrow('encryption required')
    expect(chatStore.getState().getMessage('bob@example.com', 'm1')?.deliveryError).toEqual({ text: 'Failed to send' })
    resend.mockResolvedValueOnce(undefined)
    await result.current.active.retryMessage('bob@example.com', 'm1')
    expect(chatStore.getState().getMessage('bob@example.com', 'm1')?.deliveryError).toBeUndefined()
  })

  it.each(['account generation', 'row identity'] as const)('does not restore a failed retry after a change in %s', async change => {
    const peer = change === 'row identity' ? 'identity-retry@example.com' : 'account-retry@example.com'
    const original = createMessage(peer, 'Original', { id: 'message-id', stanzaId: 'original-archive-id', isOutgoing: true })
    const previousScope = getStorageScopeJid()
    setStorageScopeJid('original@example.com')
    try {
      act(() => {
        chatStore.getState().addConversation(createConversation(peer))
        chatStore.getState().addMessage({ ...original, deliveryError: UNCONFIRMED_DELIVERY_ERROR })
      })
      const { result } = renderHook(() => ({ active: useChatActive(), ctx: useXMPPContext() }), { wrapper })
      let rejectSend!: (reason: Error) => void
      const resend = vi.spyOn(result.current.ctx.client.messages, 'resendMessage').mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => { rejectSend = reject }),
      )
      const retry = result.current.active.retryMessage(peer, original.id)
      expect(resend).toHaveBeenCalled()
      expect(chatStore.getState().getMessage(peer, original)?.deliveryError).toBeUndefined()
      act(() => {
        if (change === 'account generation') {
          setStorageScopeJid('other@example.com')
          setStorageScopeJid('original@example.com')
        } else {
          chatStore.getState().removeMessage(peer, original)
          chatStore.getState().addMessage({ ...original, stanzaId: 'different-archive-id', body: 'Different message' })
        }
      })
      rejectSend(new Error('retry refused'))
      await expect(retry).rejects.toThrow('retry refused')
      const current = chatStore.getState().getMessage(peer, original.id)
      expect(current?.stanzaId).toBe(change === 'row identity' ? 'different-archive-id' : 'original-archive-id')
      expect(current?.deliveryError).toBeUndefined()
    } finally {
      setStorageScopeJid(previousScope)
    }
  })
})
