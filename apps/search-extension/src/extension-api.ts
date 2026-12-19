import type { bangNavigationRule } from './instance'

interface ExtensionEvent<Args extends unknown[]> {
  addListener(listener: (...args: Args) => unknown): void
}

interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>
  set(items: Record<string, unknown>): Promise<void>
  remove?(keys: string | string[]): Promise<void>
}

interface ExtensionApi {
  storage: {
    local: StorageArea
    sync?: StorageArea
    onChanged?: ExtensionEvent<[changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string]>
  }
  permissions: {
    contains(permissions: { origins: string[] }): Promise<boolean>
    request(permissions: { origins: string[] }): Promise<boolean>
    remove(permissions: { origins: string[] }): Promise<boolean>
    onAdded: ExtensionEvent<[]>
    onRemoved: ExtensionEvent<[]>
  }
  declarativeNetRequest?: {
    updateDynamicRules(options: {
      removeRuleIds: number[]
      addRules: ReturnType<typeof bangNavigationRule>[]
    }): Promise<void>
  }
  runtime: {
    getURL(path: string): string
    onInstalled: ExtensionEvent<[]>
    onStartup: ExtensionEvent<[]>
    sendMessage(message: 'refresh' | { origin: string }): Promise<unknown>
    onMessage: ExtensionEvent<[message: unknown, sender: { id?: string }, reply: (response: unknown) => void]>
    id: string
  }
  tabs: {
    create(options: { url: string; active?: boolean }): Promise<unknown>
    update(options: { url: string }): Promise<unknown>
  }
  omnibox?: {
    setDefaultSuggestion(options: { description: string }): void
    onInputChanged: ExtensionEvent<[text: string, suggest: (suggestions: { content: string; description: string }[]) => void]>
    onInputEntered: ExtensionEvent<[text: string, disposition: 'currentTab' | 'newForegroundTab' | 'newBackgroundTab']>
  }
}

const globals = globalThis as typeof globalThis & { browser?: ExtensionApi; chrome: ExtensionApi }
export const extension = globals.browser ?? globals.chrome
