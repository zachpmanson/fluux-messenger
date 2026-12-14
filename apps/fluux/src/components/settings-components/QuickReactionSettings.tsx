import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ModalShell } from '@/components/ModalShell'
import { SettingsRow } from '@/components/ui/SettingsRow'
import { useSettingsStore } from '@/stores/settingsStore'
import { DEFAULT_QUICK_REACTIONS, QUICK_REACTION_SLOTS, type QuickReactionSlot } from '@/utils/quickReactions'

const EmojiPicker = lazy(() => import('../EmojiPicker').then(m => ({ default: m.EmojiPicker })))

export function QuickReactionSettings() {
  const { t } = useTranslation()
  const quickReactions = useSettingsStore(s => s.quickReactions) ?? DEFAULT_QUICK_REACTIONS
  const setQuickReaction = useSettingsStore(s => s.setQuickReaction)
  const resetQuickReactions = useSettingsStore(s => s.resetQuickReactions)
  const [slot, setSlot] = useState<QuickReactionSlot | null>(null)
  const title = t('chat.reactions')
  const close = () => setSlot(null)
  const slotLabel = (index: QuickReactionSlot) => `${title} ${index + 1}: ${quickReactions[index]}`
  const isDefault = quickReactions.every((emoji, index) => emoji === DEFAULT_QUICK_REACTIONS[index])

  return <>
    <SettingsRow label={title}>
      <div className="flex flex-wrap items-center justify-end gap-1">
        {QUICK_REACTION_SLOTS.map(index => <button
          key={index}
          type="button"
          aria-label={slotLabel(index)}
          aria-haspopup="dialog"
          title={slotLabel(index)}
          className="grid size-9 place-items-center rounded-md border border-fluux-border text-lg hover:bg-fluux-hover"
          onClick={() => setSlot(index)}
        >{quickReactions[index]}</button>)}
        <button
          type="button"
          className="px-2 py-1 text-sm text-fluux-muted hover:text-fluux-text disabled:opacity-50"
          disabled={isDefault}
          onClick={resetQuickReactions}
        >{t('avatar.reset')}</button>
      </div>
    </SettingsRow>
    {slot !== null && <ModalShell title={slotLabel(slot)} dialogLabel={slotLabel(slot)} onClose={close} width="max-w-sm">
      <div className="min-w-0 overflow-auto max-h-[65dvh]">
        <Suspense fallback={null}>
          <EmojiPicker dynamicWidth closeOnEscape={false} onClose={close} onSelect={emoji => {
            setQuickReaction(slot, emoji)
            close()
          }} />
        </Suspense>
      </div>
    </ModalShell>}
  </>
}
