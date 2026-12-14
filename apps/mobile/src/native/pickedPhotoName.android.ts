/**
 * What Android's photo picker reports as a photo's name: its media id and extension ("27.png").
 * The picker withholds real file names, so these name nothing the user would recognise.
 */
const WITHHELD_PHOTO_NAME = /^\d+(\.[a-z\d]+)?$/i

/**
 * The name for a photo from the image picker: its own name, or, where the photo picker gave only
 * a media id, `stem` with the photo's extension. Undefined when the picker gave no name.
 */
export function pickedPhotoName(fileName: string | null | undefined, stem: string): string | undefined {
  if (!fileName) return undefined
  const withheld = WITHHELD_PHOTO_NAME.exec(fileName)
  return withheld ? `${stem}${withheld[1] ?? ''}` : fileName
}
