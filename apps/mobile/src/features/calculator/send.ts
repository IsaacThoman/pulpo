import { createContext } from 'react'

export const CalculatorSendContext = createContext<((message: string) => void) | null>(null)
