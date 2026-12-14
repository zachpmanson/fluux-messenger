import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useSettingsStore } from '@/stores/settingsStore'
import { DEFAULT_QUICK_REACTIONS } from '@/utils/quickReactions'
import { QuickReactionSettings } from './QuickReactionSettings'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../EmojiPicker', () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (emoji: string) => void }) => <>
    <button onClick={() => onSelect('👩🏽‍💻')}>Choose technologist</button>
    <button onClick={() => onSelect('😂')}>Choose laugh</button>
  </>,
}))

afterEach(() => act(() => useSettingsStore.getState().resetQuickReactions()))

describe('QuickReactionSettings', () => {
  it('sets, swaps and resets the three saved choices', async () => {
    render(<QuickReactionSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'chat.reactions 2: ❤️' }))
    const picker = screen.getByRole('dialog', { name: 'chat.reactions 2: ❤️' })
    fireEvent.click(await within(picker).findByRole('button', { name: 'Choose technologist' }))
    expect(screen.getByRole('button', { name: 'chat.reactions 2: 👩🏽‍💻' })).toBeVisible()
    expect(localStorage.setItem).toHaveBeenLastCalledWith('fluux-quick-reactions', '["👍","👩🏽‍💻","😂"]')

    fireEvent.click(screen.getByRole('button', { name: 'chat.reactions 1: 👍' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Choose laugh' }))
    expect(useSettingsStore.getState().quickReactions).toEqual(['😂', '👩🏽‍💻', '👍'])
    fireEvent.click(screen.getByRole('button', { name: 'avatar.reset' }))
    expect(useSettingsStore.getState().quickReactions).toEqual(DEFAULT_QUICK_REACTIONS)
    expect(screen.getByRole('button', { name: 'avatar.reset' })).toBeDisabled()
  })

  it('does not change the setting when the picker closes without selection', async () => {
    render(<QuickReactionSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'chat.reactions 1: 👍' }))
    await screen.findByRole('button', { name: 'Choose technologist' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(useSettingsStore.getState().quickReactions).toEqual(DEFAULT_QUICK_REACTIONS)
  })
})
