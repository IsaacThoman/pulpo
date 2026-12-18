import { parentPort, workerData } from 'node:worker_threads'
import { evaluateWorkbook, type EvaluateOptions } from './index.js'
import type { WorkbookSnapshot } from '../snapshot.js'

const { snapshot, options } = workerData as { snapshot: WorkbookSnapshot; options: EvaluateOptions }
parentPort!.postMessage(await evaluateWorkbook(snapshot, options))
