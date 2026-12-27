import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Markdown } from '@/components/chat/Markdown'

declare global {
  interface Window {
    parseCount: number
    benchmark: typeof benchmark
  }
}

const container = document.getElementById('root')!
const root = createRoot(container)
function render(content: string, streaming = true) {
  flushSync(() => root.render(<Markdown assistant content={content} streaming={streaming} caret={streaming} />))
}

function fixture(count: number, references: boolean) {
  const rows = Array.from({ length: count }, (_, i) => i + 1)
  const url = (i: number) => `https://example.org/records/${i}`
  const body = rows.map(i => {
    const link = references ? `[source][${i}]` : `[source](${url(i)})`
    return `**Finding ${i}**. Data from the ${link} support this estimate.`
  }).join('\n\n')
  const definition = (i: number) => `[${i}]: ${url(i)}`
  const base = body + '\n\n' + (references ? rows.slice(0, -2).map(definition).join('\n') : 'Next steps')
  const suffix = references ? '\n' + rows.slice(-2).map(definition).join('\n') : ' to follow'.repeat(8)
  const steps = Array.from({ length: Math.ceil(suffix.length / 8) }, (_, i) => base + suffix.slice(0, (i + 1) * 8))
  return { base, steps }
}

function benchmark(count: number, references: boolean) {
  const { base, steps } = fixture(count, references)
  const html: string[] = []
  const samples: number[] = []
  // Sample the sub-millisecond updates more often to reduce timer noise.
  const runs = references && count >= 12 ? 3 : 21
  // Deliver one real display tick per chunk, excluding the intentional throttle delay.
  const timers: Window = window
  const schedule = timers.setTimeout
  let tick: (() => void) | undefined
  timers.setTimeout = (fn, delay, ...args) => {
    if (typeof fn === 'function' && delay !== undefined && [33, 66, 100].includes(delay)) {
      tick = () => fn(...args)
      return -1
    }
    return schedule(fn, delay, ...args)
  }
  let calls = 0
  try {
    for (let run = 0; run <= runs; run++) {
      render(base, false)
      render(base)
      window.parseCount = 0
      let elapsed = 0
      for (const content of steps) {
        tick = undefined
        const start = performance.now()
        render(content)
        if (!tick) throw new Error('Missing stream timer')
        flushSync(tick)
        elapsed += performance.now() - start
        if (!run) html.push(container.innerHTML)
      }
      calls = window.parseCount
      if (!calls) throw new Error('Missing ReactMarkdown instrumentation')
      if (run) samples.push(elapsed)
      render(steps.at(-1)!, false)
      if (!run) html.push(container.innerHTML)
      if (container.querySelectorAll('a').length !== count) throw new Error('Missing links')
    }
    return { html, calls, ticks: steps.length, ms: samples.sort((a, b) => a - b)[Math.floor(runs / 2)] }
  } finally {
    timers.setTimeout = schedule
  }
}

window.benchmark = benchmark
