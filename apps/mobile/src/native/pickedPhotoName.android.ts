/**
 * Names that name nothing the user would recognise: what Android's photo picker reports (its
 * media id and extension, "27.png"), and the random cache file the camera wrote the photo to
 * ("3f9c1a2e-….jpg").
 */
const WITHHELD_PHOTO_NAME = /^(?:\d+|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})(\.[a-z\d]+)?$/i

/**
 * The name for a photo from the image picker: its own name, or, where the photo picker gave only
 * a media id, `stem` with the photo's extension. Undefined when the picker gave no name.
 */
export function pickedPhotoName(fileName: string | null | undefined, stem: string): string | undefined {
  if (!fileName) return undefined
  const withheld = WITHHELD_PHOTO_NAME.exec(fileName)
  return withheld ? `${stem}${withheld[1] ?? ''}` : fileName
}
