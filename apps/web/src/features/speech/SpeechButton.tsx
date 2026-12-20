import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Loader2, Square, Volume2 } from 'lucide-react'
import { hasSpeechText } from '@pulpo/client-core'
import { speechPlayback } from './state'
import { ui } from '@/i18n/ui'
import { ActionButton } from '@/components/chat/ActionButton'

export function SpeechButton({ messageKey, text }: { messageKey: string; text: string }) {
  // Derive a primitive phase scoped to this message so other buttons never re-render during playback.
  const activePhase = useSyncExternalStore(
    speechPlayback.subscribe,
    () => {
      const snapshot = speechPlayback.getSnapshot()
      return snapshot.key === messageKey && snapshot.phase !== 'ended' ? snapshot.phase : null
    },
    () => {
      const snapshot = speechPlayback.getSnapshot()
      return snapshot.key === messageKey && snapshot.phase !== 'ended' ? snapshot.phase : null
    },
  )
  const [error, setError] = useState<string | null>(null)
  const readable = useMemo(() => hasSpeechText(text), [text])
  const active = activePhase !== null
  useEffect(() => () => { if (speechPlayback.getSnapshot().key === messageKey) speechPlayback.stop() }, [messageKey, text])
  if (!readable) return null
  const label = active ? 'Stop reading' : 'Read aloud'
  return <>
    <ActionButton
      label={ui(label)}
      aria-pressed={active}
      active={active}
      onClick={() => {
        setError(null)
        void import('./playback')
          .then(({ readAloud }) => readAloud(messageKey, text))
          .then(() => setError(speechPlayback.getSnapshot().error))
          .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      }}
    >
      {active ? activePhase === 'loading' ? <Loader2 className="size-3.5 animate-spin" /> : <Square className="size-3.5" /> : <Volume2 className="size-3.5" />}
    </ActionButton>
    {error && <span role="alert" className="text-xs text-destructive">{ui(error)}</span>}
  </>
}
