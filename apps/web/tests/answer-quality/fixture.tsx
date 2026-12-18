import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { responseWebSources } from '@pulpo/contracts'
import '../../src/index.css'
import '../../src/i18n'
import { Markdown } from '../../src/components/chat/Markdown'
import { CalculatorSendContext } from '../../src/components/chat/calculator-send'
import { WebSources } from '../../src/components/chat/web-sources'
import ShareDialog from '../../src/features/chat/ShareDialog'

const calculator = {
  version: 1, title: 'One battery or two?',
  inputs: [
    { id: 'count', label: 'Pools vacuumed daily', unit: 'pools', value: 8, min: 1, max: 12, step: 1 },
    { id: 'minutes', label: 'Motor time per pool', unit: 'min', value: 15, min: 1, max: 30, step: 1 },
    { id: 'saved', label: 'Time saved per pool', unit: 'min', value: 3, min: 0, max: 10, step: 1 },
    { id: 'hour', label: 'Value of time', unit: '$/h', value: 25, min: 0, max: 75, step: 5 },
  ],
  results: [
    { id: 'motor', label: 'Daily motor time', unit: 'min', op: 'multiply', args: ['count', 'minutes'] },
    { id: 'daily', label: 'Time saved daily', unit: 'min', op: 'multiply', args: ['count', 'saved'] },
    { id: 'annual', label: 'Annual value', unit: '$', op: 'multiply', args: ['daily', 'hour', 250 / 60] },
    { id: 'months', label: 'Payback', unit: 'mo', op: 'payback', args: [1976.76, 'annual', 12] },
  ],
  compare: { id: 'motor', targets: [{ label: 'One pack', value: 90 }, { label: 'Two packs', value: 180 }] },
}
const url = 'https://shop.example.com/kit'
const sources = responseWebSources([{
  type: 'pulpo_tool', tool: 'web_fetch', status: 'completed',
  sources: [{ url, title: 'Cordless vacuum specifications', kind: 'page',
    excerpt: 'The battery provides up to 90 minutes of motor time per charge.', retrievedAt: '2026-11-28T12:00:00.000Z' }],
}])
const answer = `**I’d take the spare battery.** At eight pools a day and 15 minutes each, your route runs 30 minutes past [one pack’s rated limit](${url}). The spare adds $289 to the base price.\n\nSaving three minutes per pool at $25 an hour over 250 workdays could pay back the $1,976.76 checkout total in 9.5 months if those minutes reduce paid work.`
const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.has('dark'))
createRoot(document.getElementById('root')!).render(<MemoryRouter>
  <div className="mx-auto max-w-3xl p-5 text-[15px]">
    <WebSources.Provider value={sources}>
      <CalculatorSendContext.Provider value={text => { document.body.dataset.submission = text }}>
        <Markdown assistant content={answer + '\n\n```calculator\n' + JSON.stringify(calculator) + '\n```'} />
      </CalculatorSendContext.Provider>
    </WebSources.Provider>
  </div>
  {params.has('share') && <ShareDialog chatId="chat" />}
</MemoryRouter>)
