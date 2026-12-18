/**
 * Drawing slides: a framework-free DOM/SVG renderer (1 px = 9,525 EMU, scaled with CSS) used by
 * the editor stage, the slide sorter, thumbnails, and previews, plus the pieces an editor needs to
 * draw text and shapes the same way.
 */
export { renderLayout, renderSlide, renderSlideHtml, type RenderOptions, type RenderedSlide } from './slide.js'
export { mountSlide, type MountedSlide, type MountOptions } from './mount.js'
export { h, s, safeUrl, styleText, textContent, toDom, toHtml, SVG_NS, type Attributes, type Styles, type VElement, type VNode } from './vnode.js'
export { applyColorMods, colorCss, DEFAULT_CLR_MAP, hslToRgb, luminance, resolveColor, rgbaCss, rgbToHsl, type ColorContext, type Rgba } from './color.js'
export { cssFontName, fontsForDeck, fontStack, substituteFont, themeFont, WEB_FONTS, type DeckFonts, type WebFont } from './fonts.js'
export {
  FALLBACK_THEME, findPlaceholder, inherit, levelStyles, masterPlaceholderType, mergeBody, mergePara, mergeRun, partChain, placeholderChain,
  resolveBackground, styleFill, styleLine, textCategory, themeFill, type Owner, type PartChain, type PlaceholderChain, type TextCategory,
} from './resolve.js'
export { autofitScale, autoNumberText, renderParagraphs, runStyle, NO_SCALE, type TextContext, type TextDefaults, type TextScale } from './text.js'
export { EMU_PER_PX, imageRect, px } from './paint.js'
export { drawChart } from './chart.js'
export { builtinTableStyle } from './table-styles.js'
export {
  customGeometry, isPresetShape, presetGeometry, presetShapeDefinition, presetShapeNames, shapeGeometry, type ConnectionSite, type GeoPath, type GeoResult,
} from '../geometry/index.js'
