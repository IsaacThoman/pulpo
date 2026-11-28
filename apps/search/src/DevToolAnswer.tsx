import { useEffect, useId, useState, type CSSProperties } from 'react'
import { convertColor, nextCronRuns, regexMatches, securePassword, transformText, type DevTool } from './dev-tools'

const actions: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '.5rem', alignItems: 'center' }
const editor: CSSProperties = { width: '100%', boxSizing: 'border-box', background: 'var(--surface)', color: 'var(--ink)',
  border: '1px solid var(--line)', borderRadius: '.55rem', padding: '.5rem .7rem', font: 'inherit' }

function CopyButton({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState<{ value: string; message: string }>()
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus({ value, message: 'Copied' })
    } catch {
      setStatus({ value, message: 'Clipboard unavailable' })
    }
  }
  return <><button type="button" className="text-button" onClick={() => { void copy() }}>Copy {label}</button>
    {status?.value === value && <span role="status">{status.message}</span>}</>
}

function Value({ label, value }: { label: string; value: string }) {
  return <div style={actions}><span>{label}</span><code style={{ overflowWrap: 'anywhere' }}>{value}</code>
    <CopyButton label={label} value={value} /></div>
}

function Timestamp({ millis }: { millis?: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [])
  const time = new Date(millis ?? now)
  const seconds = Math.round((time.getTime() - now) / 1000)
  const unit = Math.abs(seconds) >= 86_400 ? 'day' : Math.abs(seconds) >= 3600 ? 'hour' : Math.abs(seconds) >= 60 ? 'minute' : 'second'
  const divisor = { day: 86_400, hour: 3600, minute: 60, second: 1 }[unit]
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(seconds / divisor), unit)
  return <>
    <Value label="UTC" value={time.toISOString()} />
    <Value label="Local" value={new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' }).format(time)} />
    <Value label="Unix seconds" value={String(time.getTime() / 1000)} />
    <Value label="Unix milliseconds" value={String(time.getTime())} />
    <p>{relative}</p>
  </>
}

function Encoder({ tool }: { tool: Extract<DevTool, { kind: 'encoding' }> }) {
  const [value, setValue] = useState(tool.value)
  const [operation, setOperation] = useState(tool.operation)
  let result: string | undefined
  try { result = transformText(value, tool.format, operation) } catch { /* The input is incomplete or invalid. */ }
  return <>
    <div style={actions}>
      <button type="button" className="secondary-button" aria-pressed={operation === 'encode'} onClick={() => setOperation('encode')}>Encode</button>
      <button type="button" className="secondary-button" aria-pressed={operation === 'decode'} onClick={() => setOperation('decode')}>Decode</button>
    </div>
    <label>Input<textarea style={editor} rows={3} maxLength={65_536} value={value} onChange={event => setValue(event.target.value)} /></label>
    {result === undefined ? <p role="status">Invalid {tool.format === 'base64' ? 'Base64' : 'URL'} input.</p>
      : <><label>Result<textarea style={editor} rows={3} readOnly value={result} /></label><CopyButton label="result" value={result} /></>}
  </>
}

function Generator({ length }: { length?: number }) {
  const generate = () => length === undefined ? crypto.randomUUID() : securePassword(length)
  const [value, setValue] = useState(generate)
  return <><Value label={length === undefined ? 'UUID' : 'Password'} value={value} />
    <button type="button" className="secondary-button" onClick={() => setValue(generate())}>Regenerate</button></>
}

type RegexResult = { matches: ReturnType<typeof regexMatches> } | { error: string }
function RegexTester({ tool }: { tool: Extract<DevTool, { kind: 'regex' }> }) {
  const [pattern, setPattern] = useState(tool.pattern)
  const [flags, setFlags] = useState(tool.flags)
  const [sample, setSample] = useState('')
  const [result, setResult] = useState<RegexResult>()

  useEffect(() => {
    if (!pattern) return
    let worker: Worker | undefined
    let url: string | undefined
    let deadline: number | undefined
    const stop = () => {
      window.clearTimeout(deadline)
      worker?.terminate()
      if (url) URL.revokeObjectURL(url)
      url = undefined
    }
    // Run user patterns off the UI thread so excessive backtracking can be stopped.
    const debounce = window.setTimeout(() => {
      try {
        url = URL.createObjectURL(new Blob([`
          const match = ${regexMatches.toString()};
          onmessage = ({data}) => {
            try { postMessage({matches: match(...data)}); }
            catch (error) { postMessage({error: error.message}); }
          };
        `], { type: 'text/javascript' }))
        worker = new Worker(url)
        worker.onmessage = (event: MessageEvent<RegexResult>) => { setResult(event.data); stop() }
        worker.onerror = () => { setResult({ error: 'Couldn’t start the pattern tester.' }); stop() }
        deadline = window.setTimeout(() => {
          stop()
          setResult({ error: 'This pattern took too long to match.' })
        }, 500)
        worker.postMessage([pattern, flags, sample])
      } catch {
        stop()
        setResult({ error: 'The pattern tester is unavailable in this browser.' })
      }
    }, 120)
    return () => { window.clearTimeout(debounce); stop() }
  }, [pattern, flags, sample])

  const matches = result && 'matches' in result ? result.matches : []
  let position = 0
  return <>
    <label>Pattern<input style={editor} value={pattern} maxLength={500} onChange={event => { setPattern(event.target.value); setResult(undefined) }} /></label>
    <label>Flags<input style={editor} value={flags} maxLength={8} onChange={event => { setFlags(event.target.value); setResult(undefined) }} /></label>
    <label>Test string<textarea style={editor} rows={3} maxLength={10_000} value={sample}
      onChange={event => { setSample(event.target.value); setResult(undefined) }} /></label>
    <p role="status">{pattern && result && ('error' in result ? result.error : `${matches.length}${matches.length === 1000 ? '+' : ''} ${matches.length === 1 ? 'match' : 'matches'}`)}</p>
    {matches.length > 0 && <pre aria-label="Highlighted matches" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {matches.map(({ start, end }, index) => {
        const prefix = sample.slice(position, start)
        position = end
        return <span key={index}>{prefix}<mark>{sample.slice(start, end) || '│'}</mark></span>
      })}{sample.slice(position)}
    </pre>}
  </>
}

function ColorConverter({ initial }: { initial: string }) {
  const [input, setInput] = useState(initial)
  const color = convertColor(input)
  return <>
    <label>Color<input style={editor} maxLength={120} value={input} onChange={event => setInput(event.target.value)} /></label>
    {color ? <>
      <div role="img" aria-label={`Color swatch ${color.hex}`} style={{ background: color.hex, border: '1px solid var(--line)',
        borderRadius: '.65rem', minHeight: '4rem', marginBlock: '.5rem' }} />
      <Value label="HEX" value={color.hex} /><Value label="RGB" value={color.rgb} />
      <Value label="HSL" value={color.hsl} /><Value label="OKLCH" value={color.oklch} />
      <p>Contrast against white {color.whiteContrast.toFixed(2)}:1 · black {color.blackContrast.toFixed(2)}:1</p>
    </> : <p role="status">Enter a HEX, RGB, HSL, or OKLCH color.</p>}
  </>
}

function renderTool(tool: DevTool) {
  switch (tool.kind) {
    case 'http':
      return { title: `${tool.code} ${tool.name}`, body: <><p>{tool.category} · {tool.description}</p>
        <a href={tool.url} target="_blank" rel="noreferrer">MDN documentation</a></> }
    case 'epoch':
      return { title: 'Unix time', body: <Timestamp millis={tool.millis} /> }
    case 'color':
      return { title: 'Color converter', body: <ColorConverter initial={tool.value} /> }
    case 'cron': {
      const runs = nextCronRuns(tool.schedule)
      return { title: 'Cron schedule', body: <><p>{tool.schedule.description}</p>
        {runs.length ? <ol aria-label="Next runs">{runs.map(run => <li key={run.getTime()}>
          <time dateTime={run.toISOString()}>{run.toISOString().replace('T', ' ').replace(':00.000Z', ' UTC')}</time>
        </li>)}</ol> : <p>No matching dates.</p>}</> }
    }
    case 'encoding':
      return { title: tool.format === 'base64' ? 'Base64 converter' : 'URL converter', body: <Encoder tool={tool} /> }
    case 'uuid':
      return { title: 'UUID generator', body: <Generator /> }
    case 'password':
      return { title: 'Password generator', body: <Generator length={tool.length} /> }
    case 'regex':
      return { title: 'Regex tester', body: <RegexTester tool={tool} /> }
  }
}

export function DevToolAnswer({ tool, onSearchWeb }: { tool: DevTool; onSearchWeb?: () => void }) {
  const titleId = useId()
  const { title, body } = renderTool(tool)
  return <section className="answer" aria-labelledby={titleId}>
    <h2 id={titleId}>{title}</h2>
    <div key={JSON.stringify(tool)}>{body}</div>
    {onSearchWeb && <button className="text-button" type="button" onClick={onSearchWeb}>Search the web</button>}
  </section>
}
