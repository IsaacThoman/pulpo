import { useContext, useMemo, useState, type ReactNode } from 'react'
import { calculate, calculatorMessage, parseCalculator, quantity, type Calculator, type CalculatorEdits } from '@pulpo/client-core/calculator'
import { Loader2, RotateCcw, Send, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { activeLocale, ui } from '@/i18n/ui'
import { MarkdownStreamingContext } from './markdown-streaming'
import { CalculatorSendContext } from './calculator-send'

export function CalculatorBlock({ source, fallback }: { source: string; fallback: ReactNode }) {
  const streaming = useContext(MarkdownStreamingContext)
  const calculator = useMemo(() => parseCalculator(source), [source])
  if (calculator) return <CalculatorCard key={source} calculator={calculator} />
  if (!streaming) return <>{fallback}</>
  return (
    <div role="status" className="my-4 flex items-center gap-2 rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />{ui('Building calculator…')}
    </div>
  )
}

function CalculatorCard({ calculator }: { calculator: Calculator }) {
  const send = useContext(CalculatorSendContext)
  const [edits, setEdits] = useState<CalculatorEdits>({})
  const computed = calculate(calculator, edits)
  const message = calculatorMessage(calculator, edits, ui('Use these numbers and update your recommendation.'))
  const format = (value: number, unit: string) => quantity(value, unit, activeLocale())
  return (
    <section aria-label={calculator.title} className="@container my-4 rounded-2xl border bg-card p-4 text-sm text-card-foreground tabular-nums print:hidden">
      <div className="mb-4 flex items-center gap-2">
        <SlidersHorizontal className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h3 className="min-w-0 flex-1 text-base font-semibold">{calculator.title}</h3>
        <Button type="button" size="sm" variant="ghost" className="text-muted-foreground"
          disabled={!Object.keys(edits).length} onClick={() => setEdits({})}>
          <RotateCcw />{ui('Reset')}
        </Button>
      </div>
      <div className="grid gap-x-7 gap-y-2 @lg:grid-cols-2">
        {calculator.inputs.map(({ id, label, unit, min, max, step, value }) => {
          const current = edits[id] ?? value
          const display = format(current, unit)
          return (
            <label key={id} className="block min-w-0">
              <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span>{label}</span><span className="font-semibold">{display}</span>
              </span>
              <input aria-label={label} aria-valuetext={display} type="range" value={current} min={min} max={max} step={step}
                onChange={(event) => setEdits({ ...edits, [id]: event.target.valueAsNumber })}
                className="block h-8 w-full cursor-pointer accent-primary focus-visible:outline-ring" />
            </label>
          )
        })}
      </div>
      <div className="mt-2 rounded-xl bg-muted/60 p-3.5" aria-live="polite">
        {computed ? <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 font-semibold">
            <span>{computed.comparison.label}</span>
            <span className="text-lg">{format(computed.comparison.value, computed.comparison.unit)}</span>
          </div>
          {computed.targets.length > 0 && <>
            <div className="relative my-2 h-3 overflow-hidden rounded bg-foreground/10" aria-hidden="true">
              <div className="h-full bg-sky-600 dark:bg-sky-400" style={{ width: `${computed.comparison.percent}%` }} />
              {computed.targets.map(({ percent }, i) => (
                <span key={i} className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `calc(${percent}% - 2px)` }} />
              ))}
            </div>
            <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {computed.targets.map(({ label, value }, i) => <span key={i}>{label} · {format(value, computed.comparison.unit)}</span>)}
            </div>
          </>}
          {computed.metrics.length > 0 && <dl className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-3 border-t pt-3">
            {computed.metrics.map(({ id, label, value, unit }) => (
              <div key={id}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 text-lg font-semibold tracking-tight">{value === null ? ui('No payback') : format(value, unit)}</dd>
              </div>
            ))}
          </dl>}
        </> : ui('Cannot calculate with these values. Adjust the inputs or reset.')}
      </div>
      {send && <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{ui('Only changed inputs will be sent to this chat.')}</span>
        <Button type="button" disabled={!message} onClick={() => message && send(message)}><Send />{ui('Use these numbers')}</Button>
      </div>}
    </section>
  )
}
