import { useId, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'

/** A dialog with a title, a form, and OK / Cancel (Enter submits). */
export function FormDialog({ title, description, onClose, onSubmit, submitLabel, submitDisabled, wide, children, footer }: {
  title: string
  description?: string
  onClose: () => void
  /** Without it the dialog only has Close. */
  onSubmit?: () => void
  submitLabel?: string
  submitDisabled?: boolean
  wide?: boolean
  children: ReactNode
  footer?: ReactNode
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (submitDisabled || !onSubmit) return
    onSubmit()
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent onCloseAutoFocus={(event) => event.preventDefault()} className={cn('p-4 sm:p-6', wide && 'sm:max-w-2xl')}>
        <form onSubmit={submit} className="grid min-w-0 gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{title}</DialogDescription>}
          </DialogHeader>
          {children}
          <DialogFooter>
            {footer}
            {onSubmit ? (
              <>
                <Button type="button" variant="ghost" onClick={onClose}>{ui("Cancel")}</Button>
                <Button type="submit" disabled={submitDisabled}>{submitLabel ?? ui("OK")}</Button>
              </>
            ) : (
              <Button type="button" onClick={onClose}>{ui("Close")}</Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** A labelled field in a dialog. */
export function Field({ label, children, hint, className }: { label: string; children: (id: string) => ReactNode; hint?: string; className?: string }) {
  const id = useId()
  return (
    <div className={cn('grid min-w-0 gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** A number field with a unit after it. */
export function NumberField({ label, value, onChange, unit, min, max, step = 0.1 }: {
  label: string
  value: string
  onChange: (value: string) => void
  unit?: string
  min?: number
  max?: number
  step?: number
}) {
  return (
    <Field label={label}>
      {(id) => (
        <div className="flex items-center gap-2">
          <Input id={id} type="number" inputMode="decimal" value={value} min={min} max={max} step={step} onChange={(event) => onChange(event.target.value)} className="h-8 min-w-0 w-24" />
          {unit && <span className="text-sm text-muted-foreground">{unit}</span>}
        </div>
      )}
    </Field>
  )
}

/** A native select styled like the app's inputs (dialogs keep it simple and accessible). */
export function SelectField({ label, value, onChange, options }: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly { value: string; label: string }[]
}) {
  return (
    <Field label={label}>
      {(id) => (
        <select id={id} value={value} onChange={(event) => onChange(event.target.value)} className="h-8 min-w-0 w-full rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30">
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      )}
    </Field>
  )
}

/** A checkbox with its label. */
export function CheckField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="size-4 accent-primary" />
      {label}
    </label>
  )
}
