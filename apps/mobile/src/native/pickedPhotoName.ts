/**
 * The name for a photo from the image picker, or undefined when the picker gave none. iOS names
 * are always real; Android's photo picker can withhold them (see pickedPhotoName.android.ts).
 */
export function pickedPhotoName(fileName: string | null | undefined, _stem: string): string | undefined {
  return fileName || undefined
}
