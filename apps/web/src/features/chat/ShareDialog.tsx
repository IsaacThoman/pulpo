import { useEffect, useState } from 'react'
import { activeShares, prepareShare, type ShareMode, type SharePreview, type ShareRecord, type SharedChat } from '@pulpo/contracts'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { writeClipboardText } from '@/lib/clipboard'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SharedTranscript } from '@/pages/SharedChatPage'
import { activeLocale, ui } from '@/i18n/ui'
import { apiRequest } from '@/lib/api'
import { useChat } from '@/stores/chat'
import { dismissShareDialog, useShareDialog } from './chat-actions'

export default function ShareDialog({ chatId }: { chatId: string }) {
  const [mode, setMode] = useState<ShareMode>('snapshot')
  const [through, setThrough] = useState<string>()
  const [preview, setPreview] = useState<SharePreview>()
  const [links, setLinks] = useState<ShareRecord[]>([])
  const [review, setReview] = useState<SharedChat>()
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    setPreview(undefined)
    setError('')
    void Promise.all([
      apiRequest<SharePreview>(`/api/chats/${chatId}/share-preview`),
      apiRequest<{ data: { share: ShareRecord }[] }>(`/api/chat-shares?chatId=${chatId}`),
    ]).then(([data, existing]) => {
      if (cancelled) return
      setThrough((current) => current ?? data.preview.responses.at(-1)?.id)
      setPreview(data)
      setLinks(activeShares(existing))
    }).catch((cause: Error) => { if (!cancelled) setError(cause.message) })
    return () => { cancelled = true }
  }, [chatId, refresh])

  function close() {
    useShareDialog.getState().onClose?.()
    dismissShareDialog()
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await action() } catch (cause) {
      setError(cause instanceof Error ? cause.message : ui('Something went wrong'))
    } finally { setBusy(false) }
  }

  const draft = preview && prepareShare(preview, mode, through)
  const transcript = review ?? draft?.transcript
  const replies = preview?.preview.responses ?? []

  async function publish() {
    if (!draft) return
    const dialog = useShareDialog.getState()
    const link = await useChat.getState().shareChat(chatId, draft.selection)
    if (dialog !== useShareDialog.getState()) return
    setUrl(link)
    setCopied(await writeClipboardText(link))
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <DialogContent className="grid-cols-1 p-4 sm:max-w-2xl sm:p-6">
        <DialogHeader>
          <DialogTitle>{ui('Share chat')}</DialogTitle>
          <DialogDescription>{ui('Anyone with the link can read this text. Check for personal details before sharing. Files and tool activity stay private.')}</DialogDescription>
        </DialogHeader>
        {!review && !url && (
          <>
            <div className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center">
              <label className="flex items-center gap-2">
                <Switch checked={mode === 'live'} disabled={busy} onCheckedChange={(checked) => setMode(checked ? 'live' : 'snapshot')} />
                {ui('Live link')}
              </label>
              {mode === 'snapshot' && replies.length > 0 && (
                <label className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
                  <span className="shrink-0">{ui('Snapshot through')}</span>
                  <select className="min-w-0 truncate rounded-md border bg-background p-2 sm:flex-1" disabled={busy} value={draft ? through : ''} onChange={(event) => setThrough(event.target.value)}>
                    {!draft && <option value="" disabled>{ui('Choose a reply')}</option>}
                    {replies.map((reply, index) => (
                      <option key={reply.id} value={reply.id}>{index + 1} · {reply.input[0]?.content.slice(0, 72) || reply.output[0]?.content[0]?.text.slice(0, 72)}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {mode === 'live' && <p className="text-sm font-medium text-destructive">{ui('Live links also show future replies, edits and branch changes.')}</p>}
          </>
        )}
        {error && <div role="alert" className="text-sm text-destructive">{error}</div>}
        {transcript ? (
          <div className="max-h-[35dvh] sm:max-h-[45dvh] min-w-0 overflow-auto rounded-lg border">
            <SharedTranscript share={transcript} />
          </div>
        ) : <p className="text-sm text-muted-foreground">{preview ? ui('Preview unavailable') : !error && ui('Loading shared chat…')}</p>}
        {url ? (
          <div className="flex items-center gap-2">
            <Input className="flex-1" aria-label={ui('Copy share link')} readOnly value={url} onFocus={(event) => event.target.select()} />
            <Button onClick={close}>{copied ? ui('Copied share link') : ui('Close')}</Button>
          </div>
        ) : review ? (
          <Button variant="outline" onClick={() => setReview(undefined)}>{ui('Back')}</Button>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setRefresh(refresh + 1)}>{ui('Refresh')}</Button>
            <Button disabled={busy || !draft} onClick={() => void run(publish)}>{mode === 'live' ? ui('Create live link') : ui('Create snapshot')}</Button>
          </div>
        )}
        {!url && !review && links.length > 0 && (
          <section className="border-t pt-3 text-sm">
            <h3 className="mb-2 font-medium">{ui('Active links')}</h3>
            {links.map((link) => (
              <div key={link.id} className="flex flex-wrap items-center gap-2">
                <span className="mr-auto">{link.mode === 'live' ? ui('Live link') : ui('Snapshot')} · {new Date(link.createdAt).toLocaleString(activeLocale())}</span>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => {
                  setReview(await apiRequest<SharedChat>(`/api/chat-shares/${link.id}`))
                })}>{ui('Review')}</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => {
                  await apiRequest(`/api/chat-shares/${link.id}`, { method: 'DELETE' })
                  setLinks(links.filter(({ id }) => id !== link.id))
                })}>{ui('Revoke')}</Button>
              </div>
            ))}
          </section>
        )}
      </DialogContent>
    </Dialog>
  )
}
