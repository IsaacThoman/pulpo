import { createContext } from 'react'

/** Only a writable chat can submit a follow-up. No draft or server state backs these controls. */
export const CalculatorSendContext = createContext<((text: string) => void) | null>(null)
