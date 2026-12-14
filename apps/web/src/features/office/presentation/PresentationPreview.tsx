import { useEffect } from 'react'
import type { OfficePreviewBodyProps } from '../preview/types'

/** Read-only client-side preview of an uploaded presentation file. */
export default function PresentationPreview({ onUnsupported }: OfficePreviewBodyProps) {
  useEffect(() => onUnsupported('unavailable'), [onUnsupported])
  return null
}
