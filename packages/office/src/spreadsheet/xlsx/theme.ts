/**
 * The theme written into exported workbooks: Office's 2013–2022 colours with the workbook's
 * default font as the body font. Cell colours are always written as RGB, so the theme only gives
 * Excel's colour pickers and new charts their palette.
 */
import { escapeXmlAttribute, XML_DECLARATION } from '../../ooxml/xml.js'
import { OFFICE_THEME_COLORS } from './colors.js'

const SCHEME = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']

export function themeXml(bodyFont: string): string {
  const colors = SCHEME.map((name, index) => {
    const hex = OFFICE_THEME_COLORS[index]!.slice(1)
    if (name === 'dk1') return '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>'
    if (name === 'lt1') return '<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>'
    return `<a:${name}><a:srgbClr val="${hex}"/></a:${name}>`
  }).join('')
  const font = (latin: string) => `<a:latin typeface="${escapeXmlAttribute(latin)}" panose="020F0502020204030204"/><a:ea typeface=""/><a:cs typeface=""/>`
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
  const line = (width: number) => `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${solid}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`
  return `${XML_DECLARATION}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">`
    + '<a:themeElements>'
    + `<a:clrScheme name="Office">${colors}</a:clrScheme>`
    + `<a:fontScheme name="Office"><a:majorFont>${font('Calibri Light')}</a:majorFont><a:minorFont>${font(bodyFont)}</a:minorFont></a:fontScheme>`
    + '<a:fmtScheme name="Office">'
    + `<a:fillStyleLst>${solid}${solid}${solid}</a:fillStyleLst>`
    + `<a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>`
    + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
    + `<a:bgFillStyleLst>${solid}${solid}${solid}</a:bgFillStyleLst>`
    + '</a:fmtScheme>'
    + '</a:themeElements>'
    + '<a:objectDefaults/><a:extraClrSchemeLst/>'
    + '</a:theme>'
}
