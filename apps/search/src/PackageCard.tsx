import { Copy } from 'lucide-react'
import { useState } from 'react'
import { safeHttpUrl } from './navigation'

const registryNames = { npm: 'npm', pypi: 'PyPI', crates: 'crates.io', github: 'GitHub' } as const

export interface DeveloperPackage {
  registry: keyof typeof registryNames
  name: string
  version?: string
  license?: string
  weeklyDownloads?: number
  stars?: number
  description?: string
  registryUrl?: string
  repoUrl?: string
  homepageUrl?: string
}

function packageDefaults({ registry, name }: DeveloperPackage): { registryUrl?: string; repoUrl?: string; command?: string } {
  switch (registry) {
    case 'npm':
      if (/^(?:@[a-z\d][a-z\d._-]*\/)?[a-z\d][a-z\d._-]*$/i.test(name)) {
        return { registryUrl: 'https://www.npmjs.com/package/' + name, command: 'npm i ' + name }
      }
      break
    case 'pypi':
      if (/^[a-z\d](?:[a-z\d._-]*[a-z\d])?$/i.test(name)) {
        return { registryUrl: 'https://pypi.org/project/' + name + '/', command: 'pip install ' + name }
      }
      break
    case 'crates':
      if (/^[a-z\d][a-z\d_-]*$/i.test(name)) {
        return { registryUrl: 'https://crates.io/crates/' + name, command: 'cargo add ' + name }
      }
      break
    case 'github':
      if (/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(name) && !/\/\.{1,2}$/.test(name)) {
        const repoUrl = 'https://github.com/' + name
        return { repoUrl, command: 'git clone ' + repoUrl + '.git' }
      }
  }
  return {}
}

const formatCount = new Intl.NumberFormat()

export function PackageCard({ packageInfo, newTab }: { packageInfo: DeveloperPackage; newTab?: boolean }) {
  const [copyStatus, setCopyStatus] = useState<{ command: string; message: string }>()
  const { registry, name, description, license, version, weeklyDownloads, stars } = packageInfo
  const { registryUrl, repoUrl, command } = packageDefaults(packageInfo)
  const links = [
    { label: 'Registry', url: safeHttpUrl(packageInfo.registryUrl) ?? safeHttpUrl(registryUrl) },
    { label: 'Repo', url: safeHttpUrl(packageInfo.repoUrl) ?? safeHttpUrl(repoUrl) },
    { label: 'Homepage', url: safeHttpUrl(packageInfo.homepageUrl) },
  ]
  const metadata = [
    version && 'Version ' + version,
    license && 'Licensed ' + license,
    weeklyDownloads !== undefined && formatCount.format(weeklyDownloads) + ' weekly downloads',
    stars !== undefined && formatCount.format(stars) + ' stars',
  ].filter(Boolean)
  return (
    <section className="answer weather-answer" aria-label={registryNames[registry] + ' package or repository'}>
      <span className="result-date" style={{ display: 'inline-block', marginBottom: '.25rem', padding: '.2rem .5rem',
        borderRadius: '.5rem', color: 'var(--muted)', background: 'var(--subtle)' }}>{registryNames[registry]}</span>
      <h2>{name}</h2>
      {metadata.length > 0 && <p className="result-date">{metadata.join(' · ')}</p>}
      {description && <p>{description}</p>}
      {command && <div className="place-actions">
        <code>{command}</code>
        <button className="secondary-button" type="button" onClick={async () => {
          try {
            await navigator.clipboard.writeText(command)
            setCopyStatus({ command, message: 'Copied' })
          } catch {
            setCopyStatus({ command, message: 'Couldn’t copy. Select the command to copy it.' })
          }
        }}><Copy size={14} aria-hidden="true" /> Copy command</button>
        {copyStatus?.command === command && <span role="status">{copyStatus.message}</span>}
      </div>}
      {links.some(({ url }) => url) && <ul className="result-sitelinks" aria-label="Package links">
        {links.map(({ label, url }) => url && <li key={label}>
          <a href={url.href} rel="noreferrer" target={newTab ? '_blank' : undefined}>{label}</a>
        </li>)}
      </ul>}
    </section>
  )
}
