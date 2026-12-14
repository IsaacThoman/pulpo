import { useState } from 'react'
import { updateDocumentSettings } from '@pulpo/office/document'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ui } from '@/i18n/ui'
import { formatNumber } from '@/lib/format'
import { transactLocal } from '../editor/model'
import { textStats, visibleText } from '../editor/stats'
import { documentSuggestions } from '../editor/suggesting'
import { shortcutSections } from '../shortcuts'
import type { DocumentController } from '../use-document-controller'
import { CheckField, Field, FormDialog } from './common'

/** Tools › Word count (⌘⇧C): of the selection and the whole document. */
export function WordCountDialog({ controller }: { controller: DocumentController }) {
  const { editor, runtime } = controller
  if (!editor || !runtime) return null
  const all = textStats(visibleText(editor.state.doc))
  const { from, to, empty } = editor.state.selection
  const selection = empty ? null : textStats(visibleText(editor.state.doc, from, to))
  const pages = runtime.layout.layout && !runtime.layout.layout.pageless ? runtime.layout.layout.pages.length : null
  const rows: [string, number | null, number][] = [
    [ui("Pages"), null, pages ?? 0],
    [ui("Words"), selection?.words ?? null, all.words],
    [ui("Characters"), selection?.characters ?? null, all.characters],
    [ui("Characters excluding spaces"), selection?.charactersWithoutSpaces ?? null, all.charactersWithoutSpaces],
  ]
  return (
    <FormDialog title={ui("Word count")} onClose={controller.closeDialog}>
      <table className="w-full text-sm">
        <thead className="sr-only">
          <tr><th>{ui("Count")}</th>{selection && <th>{ui("Selection")}</th>}<th>{ui("Document")}</th></tr>
        </thead>
        <tbody>
          {rows.filter(([, , value], index) => index > 0 || pages !== null || value).map(([label, inSelection, total]) => (
            <tr key={label} className="border-b last:border-0">
              <th scope="row" className="py-2 text-left font-normal text-muted-foreground">{label}</th>
              {selection && <td className="py-2 text-right tabular-nums">{inSelection === null ? '' : `${formatNumber(inSelection)} / `}</td>}
              <td className="py-2 text-right font-medium tabular-nums">{formatNumber(total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </FormDialog>
  )
}

/** File › Details: the document's properties (written into the .docx) and its numbers. */
export function DetailsDialog({ controller }: { controller: DocumentController }) {
  const { editor, model, runtime } = controller
  const settings = model?.settings
  const [title, setTitle] = useState(settings?.title ?? '')
  const [subject, setSubject] = useState(settings?.subject ?? '')
  const [keywords, setKeywords] = useState(settings?.keywords ?? '')
  const [description, setDescription] = useState(settings?.description ?? '')
  if (!editor || !runtime || !model) return null
  const stats = textStats(visibleText(editor.state.doc))
  const open = model.comments.filter((thread) => !thread.resolved).length
  const suggestions = documentSuggestions(editor.state.doc).length
  const submit = () => {
    transactLocal(runtime.doc, () => updateDocumentSettings(runtime.doc, { title: title.trim() || null, subject: subject.trim() || null, keywords: keywords.trim() || null, description: description.trim() || null }))
    controller.closeDialog()
  }
  return (
    <FormDialog title={ui("Details")} onClose={controller.closeDialog} onSubmit={controller.canEdit ? submit : undefined} submitLabel={ui("Save")}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{ui("Name")}</dt><dd className="truncate">{controller.options.title}</dd>
        <dt className="text-muted-foreground">{ui("Words")}</dt><dd>{formatNumber(stats.words)}</dd>
        <dt className="text-muted-foreground">{ui("Open comments")}</dt><dd>{formatNumber(open)}</dd>
        <dt className="text-muted-foreground">{ui("Suggestions")}</dt><dd>{formatNumber(suggestions)}</dd>
      </dl>
      <fieldset className="grid gap-3" disabled={!controller.canEdit}>
        <legend className="mb-1 text-sm font-medium">{ui("Document properties")}</legend>
        <Field label={ui("Title")}>{(id) => <Input id={id} value={title} onChange={(event) => setTitle(event.target.value)} />}</Field>
        <Field label={ui("Subject")}>{(id) => <Input id={id} value={subject} onChange={(event) => setSubject(event.target.value)} />}</Field>
        <Field label={ui("Keywords")}>{(id) => <Input id={id} value={keywords} onChange={(event) => setKeywords(event.target.value)} />}</Field>
        <Field label={ui("Description")}>{(id) => <Textarea id={id} value={description} rows={3} onChange={(event) => setDescription(event.target.value)} />}</Field>
      </fieldset>
    </FormDialog>
  )
}

/** Help › Keyboard shortcuts (⌘/). */
export function ShortcutsDialog({ controller }: { controller: DocumentController }) {
  const [query, setQuery] = useState('')
  const sections = shortcutSections()
    .map((section) => ({ ...section, items: section.items.filter((item) => item.label.toLowerCase().includes(query.trim().toLowerCase())) }))
    .filter((section) => section.items.length)
  return (
    <FormDialog title={ui("Keyboard shortcuts")} onClose={controller.closeDialog} wide>
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={ui("Search shortcuts")} aria-label={ui("Search shortcuts")} autoFocus />
      <div className="grid max-h-[60dvh] gap-5 overflow-y-auto sm:grid-cols-2">
        {sections.map((section) => (
          <section key={section.title}>
            <h3 className="mb-2 text-sm font-semibold">{section.title}</h3>
            <dl className="grid gap-1 text-sm">
              {section.items.map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-3">
                  <dt className="text-muted-foreground">{item.label}</dt>
                  <dd><kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{item.keys}</kbd></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </FormDialog>
  )
}

/** Tools › Preferences. */
export function PreferencesDialog({ controller }: { controller: DocumentController }) {
  const [smartQuotes, setSmartQuotes] = useState(controller.prefs.smartQuotes)
  const [autoLists, setAutoLists] = useState(controller.prefs.autoLists)
  return (
    <FormDialog title={ui("Preferences")} onClose={controller.closeDialog} onSubmit={() => { controller.setPrefs({ smartQuotes, autoLists }); controller.closeDialog() }}>
      <div className="grid gap-3">
        <CheckField label={ui("Use smart quotes and dashes")} checked={smartQuotes} onChange={setSmartQuotes} />
        <CheckField label={ui("Automatically detect lists")} checked={autoLists} onChange={setAutoLists} />
      </div>
    </FormDialog>
  )
}
