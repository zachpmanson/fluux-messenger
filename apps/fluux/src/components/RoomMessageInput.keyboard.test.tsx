import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { roomStore } from '@fluux/sdk/stores'
import { setPlatformForTesting } from '@/platform'
import type { ComposerInputElement } from './composer/composerInput'
import { RoomMessageInput } from './RoomView'

vi.mock('@/hooks/useRoomCommandContext', () => ({ useRoomCommandContext: () => ({}) }))

const roomJid = 'room@conference.example.test'

let restorePlatform: (() => void) | undefined

function setup(platform: 'desktop' | 'mobile' = 'desktop') {
  restorePlatform = setPlatformForTesting(platform === 'mobile' ? { shell: 'mobile', os: 'ios' } : { shell: 'web', os: 'linux' })
  roomStore.getState().setDraft(roomJid, 'first line')
  const sendMessage = vi.fn().mockResolvedValue('sent')
  const props: ComponentProps<typeof RoomMessageInput> = {
    roomJid, sendMessage, sendCorrection: vi.fn(), retractMessage: vi.fn(),
    sendChatState: vi.fn(), sendWhisperChatState: vi.fn(), sendEasterEgg: vi.fn(), sendPoll: vi.fn(),
    replyingTo: null, onCancelReply: vi.fn(), editingMessage: null, onCancelEdit: vi.fn(),
    isConnected: true, sendWhisper: vi.fn(), whisperTarget: null,
  }
  render(<RoomMessageInput {...props} />)
  const input = screen.getByRole<ComposerInputElement>('combobox', { name: 'chat.messageRoom' })
  act(() => {
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  })
  return { input, sendMessage }
}

afterEach(() => {
  cleanup()
  roomStore.getState().clearDraft(roomJid)
  restorePlatform?.()
})

it('sends once when desktop Enter reaches the real room editor', async () => {
  const { input, sendMessage } = setup()
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
  expect(sendMessage.mock.calls[0].slice(0, 2)).toEqual([roomJid, 'first line'])
})

it.each([['desktop', true], ['mobile', false]] as const)(
  'keeps a newline without sending on %s (Shift = %s)', async (platform, shiftKey) => {
    const { input, sendMessage } = setup(platform)
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', shiftKey }) })
    expect(input.value).toBe('first line\n')
    expect(sendMessage).not.toHaveBeenCalled()
  },
)

it('does not send when Enter confirms IME composition', () => {
  const { input, sendMessage } = setup()
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', isComposing: true })
  expect(sendMessage).not.toHaveBeenCalled()
})
