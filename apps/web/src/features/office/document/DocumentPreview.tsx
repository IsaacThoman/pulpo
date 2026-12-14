import { useEffect } from 'react'
import type { OfficePreviewBodyProps } from '../preview/types'

/** Read-only client-side preview of an uploaded document file. */
export default function DocumentPreview({ onUnsupported }: OfficePreviewBodyProps) {
  useEffect(() => onUnsupported('unavailable'), [onUnsupported])
  return null
}
