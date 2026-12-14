import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { isDesktopRuntime } from '@/lib/runtime'

export type PdfJs = typeof import('pdfjs-dist')
export type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask } from 'pdfjs-dist'

let loading: Promise<PdfJs> | null = null

/** pdf.js, loaded on first use (it is large) with its worker, which parses PDFs off the main thread. */
export function loadPdfJs(): Promise<PdfJs> {
  loading ??= import('pdfjs-dist').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    return pdfjs
  }).catch((error: unknown) => {
    // A failed chunk load (offline, a deploy in between) can be retried.
    loading = null
    throw error
  })
  return loading
}

/**
 * Where pdf.js finds its data files, copied there by the `pdfjsAssets` Vite plugin under the
 * library's version. Absolute, because the worker fetches some of them itself and would resolve a
 * relative URL against its own script's.
 */
export function pdfjsAssetBase(version: string): string {
  return new URL(`${import.meta.env.BASE_URL}pdfjs/${version}/`, document.baseURI).href
}

/**
 * Options for opening a PDF. pdf.js 6 no longer evaluates code (the `isEvalSupported` switch of
 * older releases is gone: PostScript functions are interpreted or compiled to WebAssembly), so the
 * only thing the desktop app's content security policy (no `wasm-unsafe-eval`) affects is
 * WebAssembly, which is turned off there: image decoders then use their JavaScript fallbacks.
 */
export function pdfDocumentOptions(pdfjs: PdfJs, data: Uint8Array) {
  const base = pdfjsAssetBase(pdfjs.version)
  return {
    data,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    iccUrl: `${base}iccs/`,
    wasmUrl: `${base}wasm/`,
    useWasm: !isDesktopRuntime(),
    // Forms render as their appearance; XFA forms and document scripts are never run.
    enableXfa: false,
    stopAtErrors: false,
  }
}
