import { z } from 'zod'

export { citationKey, responseWebSources, type WebSource } from './web-sources-runtime.js'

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
