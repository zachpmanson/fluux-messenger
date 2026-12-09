import { useId, useState, type ComponentProps, type RefObject } from 'react'
import type { MentionReference, RoomOccupant } from '@fluux/sdk'
import { roomStore } from '@fluux/sdk/stores'
import { useMentionAutocomplete } from '@/hooks/useMentionAutocomplete'
import type { MessageComposer, MessageComposerHandle } from '../MessageComposer'
import { MentionAutocompleteMenu } from './MentionAutocompleteMenu'
import { RoomComposerEditor } from './RoomComposerEditor'
import { composerAutocompleteAriaProps } from './autocompleteAria'
import { usesMobileEnterKey } from './mobileEnter'

const EMPTY_OCCUPANTS = new Map<string, RoomOccupant>()

/** Shared room editor, popup, and input events. Each caller owns its draft and references. */
export function useRoomMentionComposer({
  roomJid, roomNickname, text, references, onEditorEdit, onInsertMention,
  composerRef, readOnly = false, tabIndex, onKeyDownBeforeMention,
}: {
  roomJid: string | undefined
  roomNickname?: string
  text: string
  references: readonly MentionReference[]
  onEditorEdit: (text: string, references: MentionReference[]) => void
  onInsertMention: (text: string, reference: MentionReference) => void
  composerRef: RefObject<MessageComposerHandle | null>
  readOnly?: boolean
  tabIndex?: number
  onKeyDownBeforeMention?: (event: KeyboardEvent) => boolean
}) {
  // Only an editor edit opens mentions. Bind its caret to that exact text so
  // draft recovery or selection reports cannot become a new query.
  const [typing, setTyping] = useState<{ text: string; position: number } | null>(null)
  if (typing && (typing.text !== text || readOnly)) setTyping(null)
  const caret = typing?.text === text && !readOnly ? typing.position : null

  // Read occupants, history and affiliated members non-reactively. They stay
  // fresh on keystrokes without subscribing the editor to presence or ingress.
  const store = roomStore.getState()
  const room = roomJid ? store.getRoom(roomJid) : undefined
  const messageNicks = new Set<string>()
  if (roomJid && caret !== null) {
    for (const msg of store.messages.get(roomJid) ?? []) messageNicks.add(msg.nick)
    for (const member of room?.affiliatedMembers ?? []) {
      if (member.nick) messageNicks.add(member.nick)
    }
  }
  const { state, selectMatch, moveSelection, dismiss } = useMentionAutocomplete(
    text, caret, room?.occupants ?? EMPTY_OCCUPANTS, roomNickname ?? room?.nickname ?? '', roomJid ?? '', messageNicks, references,
  )
  const listboxId = `${useId()}-mention-autocomplete`
  const selectMention = (index: number) => {
    const { newText, newCursorPosition, reference } = selectMatch(index)
    onInsertMention(newText, reference)
    composerRef.current?.placeCaret(newText, newCursorPosition)
  }

  const dropdown = state.isActive ? (
    <MentionAutocompleteMenu
      id={listboxId}
      matches={state.matches}
      totalMatches={state.totalMatches}
      selectedIndex={state.selectedIndex}
      navSerial={state.navSerial}
      onSelect={selectMention}
    />
  ) : null

  const renderInput: NonNullable<ComponentProps<typeof MessageComposer>['renderInput']> = ({
    mergedRef, value, onChange, onKeyDown, onSelect, onPaste, placeholder, ariaProps,
  }) => (
    <RoomComposerEditor
      value={value}
      references={references}
      placeholder={placeholder}
      ariaProps={state.isActive ? composerAutocompleteAriaProps({
        label: placeholder, listboxId, isOpen: true, activeOptionKey: state.matches[state.selectedIndex]?.nick,
      }) : ariaProps}
      mergedRef={mergedRef}
      readOnly={readOnly}
      tabIndex={tabIndex}
      onEdit={onEditorEdit}
      onChange={event => {
        setTyping({ text: event.target.value, position: event.target.selectionStart })
        onChange(event)
      }}
      onSelect={event => {
        const { value: selectedText, selectionStart: position, selectionEnd } = event.currentTarget
        // A duplicate report for the edit's own collapsed caret is not a new move.
        setTyping(previous => previous?.text === selectedText && previous.position === position && position === selectionEnd
          ? previous : null)
        onSelect?.(event)
      }}
      onKeyDown={event => {
        if (onKeyDownBeforeMention?.(event)) return
        if (state.isActive) {
          const { key } = event
          if (key === 'ArrowUp' || key === 'ArrowDown') {
            event.preventDefault()
            moveSelection(key === 'ArrowUp' ? 'up' : 'down')
            return
          }
          if (key === 'Tab' || (key === 'Enter' && !event.shiftKey && !usesMobileEnterKey())) {
            event.preventDefault()
            selectMention(state.selectedIndex)
            return
          }
          if (key === 'Escape') {
            event.preventDefault()
            dismiss()
            return
          }
        }
        onKeyDown(event)
      }}
      onPaste={onPaste}
    />
  )

  return { dropdown, renderInput }
}
