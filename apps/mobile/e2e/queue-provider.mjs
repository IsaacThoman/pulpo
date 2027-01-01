// Deterministic, local-only Responses fixture. POST /release completes held turns.
import http from 'node:http'
import { randomUUID } from 'node:crypto'
const held = new Map()
const requests = []
http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost')
  if (pathname === '/live') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify([...held.keys()].map((id) => ({ id, prompt: requests[id - 1].prompt }))))
    return
  }
  if (pathname === '/release' || pathname === '/add' || pathname === '/fail') {
    const id = searchParams.get('id')
    const selected = id === null && pathname === '/release' ? [...held.values()] : [held.get(Number(id))]
    if (selected.includes(undefined)) { res.writeHead(404).end('Unknown request id'); return }
    for (const turn of selected) turn(pathname, searchParams.get('text'))
    res.end(pathname === '/release' ? 'released' : 'ok')
    return
  }
  if (req.url === '/requests') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(requests)); return }
  if (req.url !== '/v1/responses') { res.writeHead(404).end(); return }
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  const last = [...(Array.isArray(body.input) ? body.input : [])].reverse().find((item) => item.role === 'user')
  const prompt = typeof body.input === 'string' ? body.input : typeof last?.content === 'string' ? last.content
    : (last?.content ?? []).filter((item) => item.type === 'input_text').map((item) => item.text).join(' ')
  const effort = body.reasoning?.effort
  requests.push({ prompt, model: body.model, input: body.input, effort, at: Date.now() })
  const requestId = requests.length
  const id = `resp_${randomUUID()}`
  const settings = `Reasoning received: ${effort ?? 'none'}.`
  const text = prompt.startsWith('Check ') ? `${settings} Prompt: ${prompt}`
    : prompt === "PARITY RICH" ? "# Rich response\n\nThis is **bold**, *italic*, and `inline code`.\n\n- First item\n- Second item\n\n| Platform | Result |\n| --- | --- |\n| Android | Ready |\n| iOS | Ready |\n\n```js\nconst parity = true;\nconsole.log(parity);\n```\n\n[Open example](https://example.com)\n\n> A quoted paragraph.\n\nFinal paragraph after the table and code block."
      : `Completed: ${prompt}`
  const item = { id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }
  const response = { id, object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'completed', model: body.model,
    output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } }
  if (!body.stream) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(response)); return }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  let sequence = 0
  const event = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...payload })}\n\n`)
  event('response.created', { response: { ...response, status: 'in_progress', output: [] } })
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 1000)
  let output = ''
  const append = (delta) => {
    if (!output) {
      event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
      event('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
    }
    output += delta
    item.content[0].text = output
    event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta })
  }
  const finish = (action, message) => {
    if (res.destroyed) return
    if (action === '/add') { append(message || ' Still streaming.'); return }
    clearInterval(heartbeat)
    held.delete(requestId)
    if (action === '/fail') {
      const error = { code: 'server_error', message: message || 'The model stopped before finishing.' }
      event('response.failed', { response: { ...response, status: 'failed', output: output ? [item] : [], error } })
      res.end()
      return
    }
    append(message || (output ? ' Finished.' : text))
    event('response.output_item.done', { output_index: 0, item })
    event('response.completed', { response })
    res.end()
  }
  res.on('close', () => { clearInterval(heartbeat); held.delete(requestId) })
  if (prompt.startsWith('HOLD')) held.set(requestId, finish)
  else if (prompt.startsWith('LIVE ')) {
    held.set(requestId, finish)
    const version = requests.filter((request) => request.prompt === prompt).length
    const detail = prompt.startsWith('LIVE Check ') ? ` ${settings}` : ''
    append(`Version ${version} is streaming.${detail}`)
  } else setTimeout(finish, 300)
}).listen(8092, '127.0.0.1', () => console.log('Queue fixture listening on 8092'))
