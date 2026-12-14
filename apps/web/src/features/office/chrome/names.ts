import { fileExtension, isLiveNameForKind, liveExtension, type OfficeDocKind } from '@pulpo/contracts'

/** A live document's name split into the part people edit and the extension it keeps. */
export function splitDocName(name: string, kind: OfficeDocKind): { base: string; extension: string } {
  if (!isLiveNameForKind(name, kind)) return { base: name, extension: liveExtension(kind) }
  const extension = fileExtension(name)
  return { base: name.slice(0, name.length - extension.length), extension: name.slice(name.length - extension.length) }
}
