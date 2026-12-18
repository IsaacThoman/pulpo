import { strToU8, zipSync } from 'fflate'

/**
 * Documents that try to escape a conversion: macros run on load, pictures and sections linked
 * from URLs and local files, RTF fields that include other files, a spreadsheet formula that
 * calls a web service, and an external OOXML image. Tests convert them with the locked profile
 * and check that nothing happened. Ported from `packages/office-converter/src/testing/
 * hostile-documents.ts` on `feat-office-suite`; the OOXML, RTF and spreadsheet cases are new.
 */

const NAMESPACES = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"',
  'xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"',
].join(' ')

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

type OdfKind = 'text' | 'spreadsheet'

function odf(kind: OdfKind, body: string, options: { scripts?: string; extra?: Record<string, string> } = {}): Uint8Array {
  const element = kind === 'text' ? 'office:text' : 'office:spreadsheet'
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NAMESPACES} office:version="1.3">
${options.scripts ?? ''}
<office:body><${element}>${body}</${element}></office:body>
</office:document-content>`
  const mediaType = `application/vnd.oasis.opendocument.${kind}`
  const extra = options.extra ?? {}
  const entries = ['content.xml', ...Object.keys(extra)].map((path) => `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="text/xml"/>`)
  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">
<manifest:file-entry manifest:full-path="/" manifest:media-type="${mediaType}"/>
${entries.join('\n')}
</manifest:manifest>`
  return zipSync({
    mimetype: [strToU8(mediaType), { level: 0 }],
    'META-INF/manifest.xml': strToU8(manifest),
    'content.xml': strToU8(content),
    ...Object.fromEntries(Object.entries(extra).map(([path, value]) => [path, strToU8(value)])),
  })
}

/** A Basic macro bound to the document's load event that writes `markerPath`. */
export function macroDocument(markerPath: string): Uint8Array {
  const module = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE script:module PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "module.dtd">
<script:module xmlns:script="http://openoffice.org/2000/script" script:name="Module1" script:language="StarBasic">Sub Main
  Dim n As Integer
  n = FreeFile
  Open "${escapeXml(markerPath)}" For Output As #n
  Print #n, "macro ran"
  Close #n
End Sub
</script:module>`
  const library = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE library:library PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "library.dtd">
<library:library xmlns:library="http://openoffice.org/2000/library" library:name="Standard" library:readonly="false" library:passwordprotected="false">
 <library:element library:name="Module1"/>
</library:library>`
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE library:libraries PUBLIC "-//OpenOffice.org//DTD OfficeDocument 1.0//EN" "libraries.dtd">
<library:libraries xmlns:library="http://openoffice.org/2000/library" xmlns:xlink="http://www.w3.org/1999/xlink">
 <library:library library:name="Standard" library:link="false"/>
</library:libraries>`
  const scripts = `<office:scripts><office:event-listeners>
<script:event-listener script:language="ooo:script" script:event-name="dom:load" xlink:href="vnd.sun.star.script:Standard.Module1.Main?language=Basic&amp;location=document" xlink:type="simple"/>
</office:event-listeners></office:scripts>`
  return odf('text', '<text:p>Macro document</text:p>', {
    scripts,
    extra: { 'Basic/Standard/Module1.xml': module, 'Basic/Standard/script-lb.xml': library, 'Basic/script-lc.xml': container },
  })
}

/** An image linked (not embedded) from `imageUrl`. */
export function linkedImageDocument(imageUrl: string): Uint8Array {
  return odf('text', `<text:p>Linked image</text:p><text:p><draw:frame draw:name="Image1" text:anchor-type="as-char" svg:width="2cm" svg:height="2cm"><draw:image xlink:href="${escapeXml(imageUrl)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></text:p>`)
}

/** A section whose content is linked from `fileUrl`, holding `cached` until the link is updated. */
export function linkedSectionDocument(fileUrl: string, cached: string): Uint8Array {
  return odf('text', `<text:p>Linked section</text:p><text:section text:name="Linked"><text:section-source xlink:href="${escapeXml(fileUrl)}" xlink:type="simple" text:filter-name="Text"/><text:p>${escapeXml(cached)}</text:p></text:section>`)
}

/** RTF fields that pull in a local text file and a picture from a URL or path. */
export function rtfFieldsDocument(includeTextPath: string, pictureSource: string): Uint8Array {
  const field = (instruction: string, result: string) => `{\\field{\\*\\fldinst ${instruction}}{\\fldrslt ${result}}}`
  return new TextEncoder().encode(`{\\rtf1\\ansi Visible ${field(`INCLUDETEXT "${includeTextPath}"`, 'cached')} and ${field(`INCLUDEPICTURE "${pictureSource}" \\\\d`, '')}}`)
}

/**
 * A spreadsheet whose only formula calls WEBSERVICE on `url` and has no saved result, so a
 * recalculation on load would fetch it.
 */
export function webServiceSpreadsheet(url: string): Uint8Array {
  return odf('spreadsheet', `<table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="string"><text:p>Visible</text:p></table:table-cell><table:table-cell table:formula="of:=WEBSERVICE(&quot;${escapeXml(url)}&quot;)"/></table:table-row></table:table>`)
}

/** A .docx whose picture is an external relationship to `imageUrl` (TargetMode="External"). */
export function externalImageDocx(imageUrl: string): Uint8Array {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body><w:p><w:r><w:t>External picture</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="remote.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:link="rIdRemote"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`
  return zipSync({
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/_rels/document.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdRemote" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${escapeXml(imageUrl)}" TargetMode="External"/></Relationships>`),
    'word/document.xml': strToU8(document),
  })
}

/** A spreadsheet of `rows` numbered rows: hundreds of printed pages from a few hundred bytes. */
export function longSpreadsheet(rows: number): Uint8Array {
  return odf('spreadsheet', `<table:table table:name="Long"><table:table-row table:number-rows-repeated="${rows}"><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row></table:table>`)
}
