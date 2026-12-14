import { createContext } from 'react'
import type { WebSource } from '@pulpo/contracts'

export const WebSources = createContext<ReadonlyMap<string, WebSource>>(new Map())
