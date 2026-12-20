import { pathToFileURL } from 'node:url'
import { main } from './program.js'

export { catalogIconContentType, createProgram, main, type CliDependencies } from './program.js'
export { preflightModelBody } from './model-preflight.js'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main()
