import type { ComponentProps, ReactNode, RefObject } from 'react'
import type { MentionReference } from '@fluux/sdk'
import { MessageComposer, type MessageComposerHandle } from '../MessageComposer'
import { useRoomMentionComposer } from './useRoomMentionComposer'

export interface RoomComposerProps extends Omit<ComponentProps<typeof MessageComposer>, 'ref' | 'value' | 'aboveInput' | 'hasExternalOverlay' | 'renderInput'> {
  roomJid: string
  threadId?: string
  roomNickname?: string
  value: string
  references: readonly MentionReference[]
  composerRef: RefObject<MessageComposerHandle | null>
  overlay?: ReactNode
  onEditorEdit: (text: string, references: MentionReference[]) => void
  onInsertMention: (text: string, reference: MentionReference) => void
  onKeyDownBeforeMention?: (event: KeyboardEvent) => boolean
}

/** The same room editor and autocomplete host for the timeline and its threads. */
export function RoomComposer({
  roomJid, threadId, roomNickname, value, references, composerRef, overlay,
  onEditorEdit, onInsertMention, onKeyDownBeforeMention, ...composer
}: RoomComposerProps) {
  const mentions = useRoomMentionComposer({
    roomJid, roomNickname, text: value, references, composerRef, onEditorEdit,
    onInsertMention, onKeyDownBeforeMention, readOnly: composer.readOnly,
    tabIndex: threadId === undefined ? undefined : 0,
  })
  const aboveInput = overlay ?? mentions.dropdown
  return <MessageComposer
    {...composer}
    ref={composerRef}
    value={value}
    renderInput={mentions.renderInput}
    aboveInput={aboveInput}
    hasExternalOverlay={aboveInput != null}
  />
}
