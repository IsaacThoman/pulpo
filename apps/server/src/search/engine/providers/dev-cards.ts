import { resultText, resultUrl } from '../../../agent/search-results.js'
import { packageTarget, type PackageRegistry, type PackageTarget } from '../planner.js'
import { cached, requestSignal, untilAborted, type AdapterOptions, type SearchCache } from '../types.js'

export interface DevPackageCard {
  name: string
  registry: PackageRegistry
  version?: string
  description?: string
  license?: string
  downloads?: number
  stars?: number
  homepage?: string
  repoUrl?: string
  installCommand?: string
  updatedAt?: string
}

interface NpmPackage {
  name?: string; description?: string; license?: string; homepage?: string
  repository?: string | { url?: string }; 'dist-tags'?: { latest?: string }; time?: { modified?: string }
}
interface PypiPackage {
  info?: { name?: string; version?: string; summary?: string; license_expression?: string; license?: string; home_page?: string; project_urls?: Record<string, string> }
  urls?: Array<{ upload_time_iso_8601?: string }>
}
interface CratePackage {
  crate?: { name?: string; max_stable_version?: string; max_version?: string; description?: string; downloads?: number; homepage?: string; repository?: string; updated_at?: string }
  versions?: Array<{ num?: string; license?: string }>
}
interface GithubRepo {
  full_name?: string; description?: string; license?: { spdx_id?: string }; stargazers_count?: number; homepage?: string; html_url?: string; pushed_at?: string
}

function repository(value: string | undefined) {
  return resultUrl(value?.replace(/^git\+/, '').replace(/^git:\/\/github\.com\//i, 'https://github.com/'))
}

/** Look up validated package coordinates with a total HTTP deadline of at most 1.5 seconds. */
export function createDevCardResolver(options: AdapterOptions & { cache?: SearchCache } = {}) {
  const fetcher = options.fetch ?? globalThis.fetch
  return async (target: PackageTarget, signal?: AbortSignal): Promise<DevPackageCard | undefined> => {
    const parsed = packageTarget(target.registry + ' ' + target.name)
    if (parsed?.name !== target.name || parsed.registry !== target.registry) return
    const { registry, name } = target
    const encoded = encodeURIComponent(name)
    const deadline = requestSignal(signal, Math.min(options.timeoutMs ?? 1_500, 1_500))
    const key = 'search:devcard:v1:' + registry + ':' + name.toLowerCase()
    const work = cached<DevPackageCard | null>(options.cache, key, 3_600, async () => {
      async function json<T>(url: string): Promise<T | undefined> {
        deadline.throwIfAborted()
        const response = await untilAborted(fetcher(url, { signal: deadline, headers: { Accept: 'application/json', 'User-Agent': 'PulpoSearch/1.0' } }), deadline)
        if (response.status === 404) return
        if (!response.ok) throw new Error(registry + ' returned HTTP ' + response.status)
        return untilAborted(response.json() as Promise<T>, deadline)
      }

      if (registry === 'npm') {
        const [pkg, stats] = await Promise.all([
          json<NpmPackage>('https://registry.npmjs.org/' + encoded),
          json<{ downloads?: number }>('https://api.npmjs.org/downloads/point/last-week/' + encoded).catch(() => undefined),
        ])
        if (!pkg?.name) return null
        const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
        return {
          name: pkg.name, registry, version: pkg['dist-tags']?.latest, description: resultText(pkg.description, 350) || undefined,
          license: resultText(pkg.license, 100) || undefined, homepage: resultUrl(pkg.homepage), repoUrl: repository(repo),
          downloads: stats?.downloads, updatedAt: pkg.time?.modified, installCommand: 'npm install ' + name,
        }
      }

      if (registry === 'pypi') {
        const data = await json<PypiPackage>('https://pypi.org/pypi/' + encoded + '/json')
        const pkg = data?.info
        if (!pkg?.name) return null
        const projects = Object.entries(pkg.project_urls ?? {})
        return {
          name: pkg.name, registry, version: pkg.version, description: resultText(pkg.summary, 350) || undefined,
          license: resultText(pkg.license_expression ?? pkg.license, 100) || undefined,
          homepage: resultUrl(pkg.home_page) ?? resultUrl(projects.find(([key]) => /^homepage$/i.test(key))?.[1]),
          repoUrl: repository(projects.find(([key]) => /^(?:source(?: code)?|repository|github|code)$/i.test(key))?.[1]),
          updatedAt: data?.urls?.map(row => row.upload_time_iso_8601).filter(Boolean).sort().at(-1), installCommand: 'pip install ' + name,
        }
      }

      if (registry === 'crates') {
        const data = await json<CratePackage>('https://crates.io/api/v1/crates/' + encoded)
        const pkg = data?.crate
        if (!pkg?.name) return null
        const version = pkg.max_stable_version ?? pkg.max_version
        return {
          name: pkg.name, registry, version, description: resultText(pkg.description, 350) || undefined,
          license: data?.versions?.find(item => item.num === version)?.license, downloads: pkg.downloads,
          homepage: resultUrl(pkg.homepage), repoUrl: repository(pkg.repository), updatedAt: pkg.updated_at, installCommand: 'cargo add ' + name,
        }
      }

      const repo = await json<GithubRepo>('https://api.github.com/repos/' + name.split('/').map(encodeURIComponent).join('/'))
      if (!repo?.full_name) return null
      return {
        name: repo.full_name, registry, description: resultText(repo.description, 350) || undefined,
        license: repo.license?.spdx_id, stars: repo.stargazers_count, homepage: resultUrl(repo.homepage),
        repoUrl: resultUrl(repo.html_url), updatedAt: repo.pushed_at,
        installCommand: 'git clone https://github.com/' + name + '.git',
      }
    }, { negativeTtl: 600 })
    const resolved = await untilAborted(work, deadline)
    return resolved ?? undefined
  }
}
