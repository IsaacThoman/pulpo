import { useEffect, useState } from 'react'
import { Activity, Eye, EyeOff, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { apiRequest } from '@/lib/api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { hideProviderApiKey, providerApiKeyPatch } from './provider-key-state'
import { SensitiveRevealDialog, type SensitiveRevealCredentials } from '@/components/admin/SensitiveRevealDialog'
import { DATA_RETENTION_TAGS_SETTING_KEY, parseDataRetentionTags, type DataRetentionTag } from '@pulpo/contracts'
import { DataRetentionBadgeMark } from '@/components/chat/DataRetentionBadge'
import { DataRetentionTagsEditor } from './DataRetentionTagsEditor'

type CacheAffinityMode = 'none' | 'openai_prompt_cache_key' | 'fireworks_session_affinity'
type CacheIsolationMode = 'none' | 'fireworks_prompt_cache_isolation'
type CacheScope = 'agent_run' | 'chat' | 'user'
type ToolResultImageMode = 'native' | 'user_message'
type ApiFormat = 'openai_responses' | 'openai_chat_completions' | 'mistral_chat_completions' | 'anthropic_messages' | 'google_gemini'

const DEFAULT_BASE_URLS: Record<ApiFormat, string> = {
  openai_responses: 'https://api.openai.com/v1',
  openai_chat_completions: 'https://api.openai.com/v1',
  mistral_chat_completions: 'https://api.mistral.ai/v1',
  anthropic_messages: 'https://api.anthropic.com/v1',
  google_gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

// Anthropic and Google Gemini cache by request prefix, so OpenAI and Fireworks cache routing settings do not apply.
const usesCacheRouting = (format: ApiFormat) => format !== 'anthropic_messages' && format !== 'google_gemini'

function apiFormatLabel(format: ApiFormat): string {
  if (format === 'openai_chat_completions') return ui("Chat Completions")
  if (format === 'mistral_chat_completions') return ui("Mistral Chat Completions")
  if (format === 'anthropic_messages') return ui("Anthropic Messages")
  if (format === 'google_gemini') return ui("Google Gemini")
  return ui("OpenAI Responses")
}

interface AdminProvider {
  id: string
  name: string
  apiFormat?: ApiFormat
  baseUrl: string
  hasApiKey: boolean
  modelCount: number
  cacheAffinityMode: CacheAffinityMode
  cacheAffinityScope: CacheScope
  cacheIsolationMode: CacheIsolationMode
  cacheIsolationScope: CacheScope
  toolResultImageMode: ToolResultImageMode
  convertImagesToWebp: boolean
  webpQuality: number
  dataRetentionTagId: string | null
  lastHealthStatus?: string | null
}

const NO_RETENTION_TAG = '__none__'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ui, uit } from '@/i18n/ui'

type Draft = {
  id?: string
  name: string
  apiFormat: ApiFormat
  baseUrl: string
  apiKey: string
  apiKeyChanged: boolean
  hasSavedApiKey: boolean
  cacheAffinityMode: CacheAffinityMode
  cacheAffinityScope: CacheScope
  cacheIsolationMode: CacheIsolationMode
  cacheIsolationScope: CacheScope
  toolResultImageMode: ToolResultImageMode
  convertImagesToWebp: boolean
  webpQuality: string
  dataRetentionTagId: string | null
}

const emptyDraft = (): Draft => ({
  name: '',
  apiFormat: 'openai_responses',
  baseUrl: DEFAULT_BASE_URLS.openai_responses,
  apiKey: '',
  apiKeyChanged: false,
  hasSavedApiKey: false,
  cacheAffinityMode: 'openai_prompt_cache_key',
  cacheAffinityScope: 'chat',
  cacheIsolationMode: 'none',
  cacheIsolationScope: 'user',
  toolResultImageMode: 'native',
  convertImagesToWebp: false,
  webpQuality: '80',
  dataRetentionTagId: null,
})

export function AdminProvidersPage() {
  const [providers, setProviders] = useState<AdminProvider[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [showKey, setShowKey] = useState(false)
  const [revealOpen, setRevealOpen] = useState(false)
  const [retentionTags, setRetentionTags] = useState<DataRetentionTag[]>([])

  const load = async () => {
    const [providerResponse, modelResponse, speechResponse, settingsResponse] = await Promise.all([
      apiRequest<{ data: Omit<AdminProvider, 'modelCount'>[] }>('/api/admin/providers'),
      apiRequest<{ data: Array<{ providerConnectionId: string }> }>('/api/admin/models'),
      apiRequest<{ data: Array<{ providerConnectionId: string }> }>('/api/admin/speech-models'),
      apiRequest<{ values: Record<string, unknown> }>('/api/admin/settings'),
    ])
    setRetentionTags(parseDataRetentionTags(settingsResponse.values[DATA_RETENTION_TAGS_SETTING_KEY]))
    setProviders(providerResponse.data.map((provider) => ({
      ...provider,
      modelCount: [...modelResponse.data, ...speechResponse.data].filter((model) => model.providerConnectionId === provider.id).length,
    })))
  }

  useEffect(() => { void load() }, [])

  const saveRetentionTags = async (tags: DataRetentionTag[]) => {
    const response = await apiRequest<{ values: Record<string, unknown> }>('/api/admin/settings', {
      method: 'PATCH', body: { [DATA_RETENTION_TAGS_SETTING_KEY]: tags },
    })
    setRetentionTags(parseDataRetentionTags(response.values[DATA_RETENTION_TAGS_SETTING_KEY]))
  }

  const retentionTagUsage = new Map<string, number>()
  for (const provider of providers) {
    if (provider.dataRetentionTagId) retentionTagUsage.set(provider.dataRetentionTagId, (retentionTagUsage.get(provider.dataRetentionTagId) ?? 0) + 1)
  }

  const openAdd = () => {
    setShowKey(false)
    setRevealOpen(false)
    setDraft(emptyDraft())
  }

  const openEdit = (p: AdminProvider) => {
    setShowKey(false)
    setDraft({
      id: p.id,
      name: p.name,
      apiFormat: p.apiFormat ?? 'openai_responses',
      baseUrl: p.baseUrl,
      apiKey: '',
      apiKeyChanged: false,
      hasSavedApiKey: p.hasApiKey,
      cacheAffinityMode: p.cacheAffinityMode,
      cacheAffinityScope: p.cacheAffinityScope,
      cacheIsolationMode: p.cacheIsolationMode,
      cacheIsolationScope: p.cacheIsolationScope,
      toolResultImageMode: p.toolResultImageMode,
      convertImagesToWebp: p.convertImagesToWebp ?? false,
      webpQuality: String(p.webpQuality ?? 80),
      // A tag deleted since it was assigned no longer shows, so saving clears it.
      dataRetentionTagId: retentionTags.some((tag) => tag.id === p.dataRetentionTagId) ? p.dataRetentionTagId : null,
    })
  }

  const closeEditor = () => {
    setDraft(null)
    setShowKey(false)
    setRevealOpen(false)
  }

  const beginReveal = () => {
    if (!draft?.id || !draft.hasSavedApiKey || draft.apiKeyChanged) {
      setShowKey(true)
      return
    }
    setRevealOpen(true)
  }

  const reveal = async (credentials: SensitiveRevealCredentials) => {
    if (!draft?.id) return
    const providerId = draft.id
    const result = await apiRequest<{ apiKey: string }>(`/api/admin/providers/${providerId}/api-key/reveal`, {
      method: 'POST', body: credentials,
    })
    setDraft((current) => current?.id === providerId ? { ...current, apiKey: result.apiKey, apiKeyChanged: false } : current)
    setShowKey(true)
  }

  const toggleKeyVisibility = () => {
    if (!draft) return
    if (!showKey) {
      beginReveal()
      return
    }
    setShowKey(false)
    setDraft(hideProviderApiKey(draft))
  }

  const quality = Number(draft?.webpQuality)
  const qualityValid = Number.isInteger(quality) && quality >= 1 && quality <= 100

  const save = async () => {
    if (!draft?.name.trim() || !draft.baseUrl.trim() || (draft.convertImagesToWebp && !qualityValid)) return
    if (draft.id) {
      await apiRequest(`/api/admin/providers/${draft.id}`, {
        method: 'PATCH', body: {
          name: draft.name.trim(), apiFormat: draft.apiFormat, baseUrl: draft.baseUrl.trim(),
          cacheAffinityMode: usesCacheRouting(draft.apiFormat) ? draft.cacheAffinityMode : 'none',
          cacheAffinityScope: draft.cacheAffinityScope,
          cacheIsolationMode: usesCacheRouting(draft.apiFormat) ? draft.cacheIsolationMode : 'none',
          cacheIsolationScope: draft.cacheIsolationScope,
          toolResultImageMode: draft.toolResultImageMode,
          convertImagesToWebp: draft.convertImagesToWebp,
          webpQuality: qualityValid ? quality : 80,
          dataRetentionTagId: draft.dataRetentionTagId,
          ...providerApiKeyPatch(draft),
        },
      })
    } else {
      await apiRequest('/api/admin/providers', {
        method: 'POST', body: {
          name: draft.name.trim(), apiFormat: draft.apiFormat, baseUrl: draft.baseUrl.trim(), apiKey: draft.apiKey, requestTimeoutMs: 120_000,
          cacheAffinityMode: usesCacheRouting(draft.apiFormat) ? draft.cacheAffinityMode : 'none',
          cacheAffinityScope: draft.cacheAffinityScope,
          cacheIsolationMode: usesCacheRouting(draft.apiFormat) ? draft.cacheIsolationMode : 'none',
          cacheIsolationScope: draft.cacheIsolationScope,
          toolResultImageMode: draft.toolResultImageMode,
          convertImagesToWebp: draft.convertImagesToWebp,
          webpQuality: qualityValid ? quality : 80,
          dataRetentionTagId: draft.dataRetentionTagId,
        },
      })
    }
    await load()
    closeEditor()
  }

  const remove = async (id: string) => {
    await apiRequest(`/api/admin/providers/${id}`, { method: 'DELETE' })
    await load()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="text-lg font-semibold">{ui("Providers")}</h2>
        <Badge variant="secondary">{providers.length}</Badge>
        <div className="flex-1" />
        <Button size="sm" onClick={openAdd}>
          <Plus /> {ui("Add provider")} </Button>
      </div>
      <p className="text-sm text-muted-foreground"> {ui("Manage reusable upstream endpoints and API keys.")} </p>

      <Card className="gap-0 rounded-lg py-0 shadow-none">
        <CardContent className="overflow-x-auto px-0 py-0">
          <table className="data-table">
            <thead>
              <tr className="border-b">
                <th className="px-3 py-2">{ui("Name")}</th>
                <th className="px-3 py-2">{ui("API format")}</th>
                <th className="px-3 py-2">{ui("Base URL")}</th>
                <th className="px-3 py-2">{ui("Linked models")}</th>
                <th className="px-3 py-2">{ui("API key")}</th>
                <th className="px-3 py-2">{ui("Prompt cache")}</th>
                <th className="px-3 py-2">{ui("Data retention")}</th>
                <th className="px-3 py-2 text-right">{ui("Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2 font-medium">{p.name}</td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="font-normal">{apiFormatLabel(p.apiFormat ?? 'openai_responses')}</Badge>
                  </td>
                  <td className="max-w-[280px] truncate px-3 py-2">
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      {p.baseUrl}
                    </code>
                  </td>
                  <td className="px-3 py-2 tabular-nums text-muted-foreground">{p.modelCount}</td>
                  <td className="px-3 py-2">
                    <Badge variant={p.hasApiKey ? 'secondary' : 'outline'} className="font-normal">
                      {p.hasApiKey ? ui("Configured") : ui("Missing")}
                    </Badge>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant={p.cacheAffinityMode === 'none' || !usesCacheRouting(p.apiFormat ?? 'openai_responses') ? 'outline' : 'secondary'} className="font-normal">
                      {(p.apiFormat ?? 'openai_responses') === 'google_gemini'
                        ? ui("Automatic")
                        : !usesCacheRouting(p.apiFormat ?? 'openai_responses')
                        ? ui("Per model")
                        : p.cacheAffinityMode === 'openai_prompt_cache_key'
                        ? uit`OpenAI · ${p.cacheAffinityScope}`
                        : p.cacheAffinityMode === 'fireworks_session_affinity'
                          ? uit`Fireworks · ${p.cacheAffinityScope}`
                          : ui("Disabled")}
                    </Badge>
                  </td>
                  <td className="px-3 py-2">
                    {(() => {
                      const tag = retentionTags.find((candidate) => candidate.id === p.dataRetentionTagId)
                      return tag
                        ? <span className="flex items-center gap-1.5 whitespace-nowrap"><DataRetentionBadgeMark tag={tag} />{tag.name}</span>
                        : <span className="text-muted-foreground">{ui("None")}</span>
                    })()}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Check health")}
                        onClick={() => void apiRequest(`/api/admin/providers/${p.id}/health`, { method: 'POST' }).then(load)}
                      >
                        <Activity className="size-3.5" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Edit")}
                        onClick={() => openEdit(p)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Delete")}
                        className="hover:text-destructive"
                        onClick={() => void remove(p.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {!providers.length && (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground"> {ui("No providers yet. Add one to reuse it across models.")} </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <DataRetentionTagsEditor tags={retentionTags} providerUsage={retentionTagUsage} onSave={saveRetentionTags} />

      <Dialog open={!!draft} onOpenChange={(v) => !v && closeEditor()}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{draft?.id ? ui("Edit provider") : ui("Add provider")}</DialogTitle>
          </DialogHeader>
          {draft && (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <Label htmlFor="prov-name">{ui("Provider name")}</Label>
                <Input
                  id="prov-name"
                  placeholder={ui("OpenAI Production")}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prov-retention">{ui("Data retention tag")}</Label>
                <Select
                  value={draft.dataRetentionTagId ?? NO_RETENTION_TAG}
                  onValueChange={(value) => setDraft({ ...draft, dataRetentionTagId: value === NO_RETENTION_TAG ? null : value })}
                >
                  <SelectTrigger id="prov-retention" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_RETENTION_TAG}>{ui("None")}</SelectItem>
                    {retentionTags.map((tag) => (
                      <SelectItem key={tag.id} value={tag.id}>
                        <DataRetentionBadgeMark tag={tag} className="size-3.5" />{tag.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{ui("Default badge shown beside this provider. Models can override it.")}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prov-format">{ui("API format")}</Label>
                <Select
                  value={draft.apiFormat}
                  onValueChange={(apiFormat: ApiFormat) => setDraft({
                    ...draft,
                    apiFormat,
                    // Follow the protocol's default endpoint unless the URL was customized.
                    baseUrl: Object.values(DEFAULT_BASE_URLS).includes(draft.baseUrl.trim()) ? DEFAULT_BASE_URLS[apiFormat] : draft.baseUrl,
                    cacheAffinityMode: usesCacheRouting(apiFormat) ? draft.cacheAffinityMode : 'none',
                    cacheIsolationMode: usesCacheRouting(apiFormat) ? draft.cacheIsolationMode : 'none',
                  })}
                >
                  <SelectTrigger id="prov-format" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai_responses">{ui("OpenAI Responses (/responses)")}</SelectItem>
                    <SelectItem value="openai_chat_completions">{ui("OpenAI Chat Completions (/chat/completions)")}</SelectItem>
                    <SelectItem value="mistral_chat_completions">{ui("Mistral Chat Completions (/chat/completions)")}</SelectItem>
                    <SelectItem value="anthropic_messages">{ui("Anthropic Messages (/messages)")}</SelectItem>
                    <SelectItem value="google_gemini">{ui("Google Gemini (:generateContent)")}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{ui("The protocol Pulpo uses for text generation with this provider. Pulpo translates requests and responses, so chats and the public API work the same with every format.")}</p>
              </div>
              {usesCacheRouting(draft.apiFormat) && <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>{ui("Cache affinity transport")}</Label>
                  <Select value={draft.cacheAffinityMode} onValueChange={(cacheAffinityMode: CacheAffinityMode) => setDraft({ ...draft, cacheAffinityMode })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{ui("Disabled")}</SelectItem>
                      <SelectItem value="openai_prompt_cache_key">{ui("OpenAI prompt_cache_key")}</SelectItem>
                      <SelectItem value="fireworks_session_affinity">{ui("Fireworks x-session-affinity")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{ui("Uses a supported request field or header; no arbitrary headers are accepted.")}</p>
                </div>
                <div className="space-y-1.5">
                  <Label>{ui("Affinity scope")}</Label>
                  <Select disabled={draft.cacheAffinityMode === 'none'} value={draft.cacheAffinityScope} onValueChange={(cacheAffinityScope: CacheScope) => setDraft({ ...draft, cacheAffinityScope })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent_run">{ui("Agent run / response")}</SelectItem>
                      <SelectItem value="chat">{ui("Chat")}</SelectItem>
                      <SelectItem value="user">{ui("User")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>{ui("Cache isolation")}</Label>
                  <Select value={draft.cacheIsolationMode} onValueChange={(cacheIsolationMode: CacheIsolationMode) => setDraft({ ...draft, cacheIsolationMode })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{ui("Disabled")}</SelectItem>
                      <SelectItem value="fireworks_prompt_cache_isolation">{ui("Fireworks isolation header")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{ui("Isolation scope")}</Label>
                  <Select disabled={draft.cacheIsolationMode === 'none'} value={draft.cacheIsolationScope} onValueChange={(cacheIsolationScope: CacheScope) => setDraft({ ...draft, cacheIsolationScope })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent_run">{ui("Agent run / response")}</SelectItem>
                      <SelectItem value="chat">{ui("Chat")}</SelectItem>
                      <SelectItem value="user">{ui("User")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              </>}
              <div className="space-y-1.5">
                <Label>{ui("Tool-result images")}</Label>
                <Select value={draft.toolResultImageMode} onValueChange={(toolResultImageMode: ToolResultImageMode) => setDraft({ ...draft, toolResultImageMode })}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="native">{ui("Native tool result")}</SelectItem>
                    <SelectItem value="user_message">{ui("User message compatibility")}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{ui("Use user-message compatibility only for providers that reject images returned by tools.")}</p>
              </div>
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="prov-webp">{ui("Convert images to WebP")}</Label>
                  <Switch id="prov-webp" checked={draft.convertImagesToWebp} onCheckedChange={(convertImagesToWebp) => setDraft({ ...draft, convertImagesToWebp })} />
                </div>
                <p className="text-xs text-muted-foreground">{ui("Compress uploaded and tool images before sending them to this provider. Original files and image dimensions are preserved. Enable only if the provider supports WebP.")}</p>
                {draft.convertImagesToWebp && (
                  <div className="space-y-1.5">
                    <Label htmlFor="prov-webp-quality">{ui("WebP quality")}</Label>
                    <Input id="prov-webp-quality" type="number" min={1} max={100} step={1} value={draft.webpQuality} aria-invalid={!qualityValid} aria-describedby="prov-webp-quality-help" onChange={(e) => setDraft({ ...draft, webpQuality: e.target.value })} />
                    <p id="prov-webp-quality-help" className="text-xs text-muted-foreground">{ui("Enter a whole number from 1 to 100. Higher quality retains more detail and produces larger files. Default: 80.")}</p>
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prov-url">{ui("Provider base URL")}</Label>
                <Input
                  id="prov-url"
                  className="font-mono text-xs"
                  placeholder={DEFAULT_BASE_URLS[draft.apiFormat]}
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prov-key">{ui("Provider API key")}</Label>
                <div className="relative">
                  <Input
                    id="prov-key"
                    type={showKey ? 'text' : 'password'}
                    className="pr-10 font-mono text-xs"
                    placeholder={draft.hasSavedApiKey ? '••••••••••••••••' : ui("sk-…")}
                    value={draft.apiKey}
                    onChange={(e) => setDraft({ ...draft, apiKey: e.target.value, apiKeyChanged: true })}
                  />
                  {(draft.apiKey || draft.hasSavedApiKey) && (
                    <button
                      type="button"
                      onClick={toggleKeyVisibility}
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:text-foreground"
                      aria-label={showKey ? ui("Hide provider API key") : ui("Show provider API key")}
                    >
                      {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeEditor}> {ui("Cancel")} </Button>
            <Button
              onClick={() => void save()}
              disabled={!draft?.name.trim() || !draft.baseUrl.trim() || (draft.convertImagesToWebp && !qualityValid)}
            >
              {draft?.id ? ui("Save") : ui("Create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SensitiveRevealDialog
        open={revealOpen}
        description={ui("Provider API keys are sensitive. Confirm your identity before revealing this saved key.")}
        onOpenChange={setRevealOpen}
        onConfirm={reveal}
      />
    </div>
  )
}
