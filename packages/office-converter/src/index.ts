import { parseConfig } from './config.js'
import { createConverterServer } from './server.js'
import { convertWithSoffice, prepareTemplateProfile, sofficeVersion } from './soffice.js'

const config = parseConfig(process.env)
let templateProfile = ''
const { server, setReady } = createConverterServer(config, (job) => convertWithSoffice(config, templateProfile, job))

server.listen(config.port, config.host, () => {
  console.log(`office-converter: listening on ${config.host}:${config.port}${config.token ? '' : ' without a token'}`)
})

try {
  templateProfile = await prepareTemplateProfile(config)
  const libreoffice = await sofficeVersion(config)
  setReady(true, { libreoffice })
  console.log(`office-converter: LibreOffice ${libreoffice ?? '(unknown version)'} is ready (${config.sofficePath})`)
} catch (error) {
  console.error('office-converter: LibreOffice failed to start', error)
  process.exit(1)
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    setReady(false)
    // Running jobs finish (each is bounded by its timeout); the container is stopped after that.
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), config.timeoutMs + 5_000).unref()
  })
}
