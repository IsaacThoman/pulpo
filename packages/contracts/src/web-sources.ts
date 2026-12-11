import { z } from 'zod'

/** Evidence recorded by a successful web tool. The URL is the citation key across tools. */
export const webSourceSchema = z.object({
  kind: z.enum(['snippet', 'page']),
  url: z.string().max(4096).refine(value => {
    if (!/^https?:\/\//i.test(value)) return false
    try {
      const url = new URL(value)
      return Boolean(url.hostname) && !url.username && !url.password
    } catch { return false }
  }),
  title: z.string().min(1).max(300),
  excerpt: z.string().max(600),
  date: z.string().max(80).optional(),
  retrievedAt: z.iso.datetime(),
})
export type WebSource = z.infer<typeof webSourceSchema>

/** Preserve query strings (often SKU selectors). A page fragment points into the same source. */
export function citationKey(value: string): string {
  try {
    const url = new URL(value)
    url.hash = ''
    return url.href
  } catch { return '' }
}

/** Ignore tool arguments, failures and untrusted model-generated metadata. Prefer a page over a snippet. */
export function responseWebSources(output: readonly unknown[] | undefined): Map<string, WebSource> {
  const byUrl = new Map<string, WebSource>()
  for (const item of output ?? []) {
    const tool = item as Record<string, unknown> | null
    if (tool?.type !== 'pulpo_tool' || tool.status !== 'completed' || tool.isError || !Array.isArray(tool.sources)
      || (tool.tool !== 'web_search' && tool.tool !== 'web_fetch')) continue
    for (const raw of tool.sources.slice(0, 20)) {
      const source = webSourceSchema.safeParse(raw).data
      if (!source || (tool.tool === 'web_fetch') !== (source.kind === 'page')) continue
      const key = citationKey(source.url)
      if (key && (!byUrl.has(key) || source.kind === 'page')) byUrl.set(key, source)
    }
  }
  return byUrl
}
