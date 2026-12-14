/**
 * Office measurement units. DrawingML positions are in EMUs (English Metric Units),
 * WordprocessingML lengths mostly in twentieths of a point (twips) and font sizes in half-points.
 * Screen pixels are CSS pixels at 96 per inch.
 */
export const EMU_PER_INCH = 914_400
export const EMU_PER_POINT = 12_700
export const EMU_PER_PIXEL = 9_525
export const TWIPS_PER_POINT = 20
export const POINTS_PER_INCH = 72
export const PIXELS_PER_INCH = 96

export const emuToPixels = (emu: number): number => emu / EMU_PER_PIXEL
export const pixelsToEmu = (pixels: number): number => Math.round(pixels * EMU_PER_PIXEL)
export const emuToPoints = (emu: number): number => emu / EMU_PER_POINT
export const pointsToEmu = (points: number): number => Math.round(points * EMU_PER_POINT)
export const twipsToPoints = (twips: number): number => twips / TWIPS_PER_POINT
export const pointsToTwips = (points: number): number => Math.round(points * TWIPS_PER_POINT)
export const halfPointsToPoints = (halfPoints: number): number => halfPoints / 2
export const pointsToHalfPoints = (points: number): number => Math.round(points * 2)
export const pointsToPixels = (points: number): number => points * PIXELS_PER_INCH / POINTS_PER_INCH
export const pixelsToPoints = (pixels: number): number => pixels * POINTS_PER_INCH / PIXELS_PER_INCH
