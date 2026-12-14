// @vitest-environment jsdom
import { act, createElement, type ComponentProps, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  node: { id: 'id', kind: 'blob', name: 'Draft.docx', contentChecksum: 'reviewed' },
  forget: vi.fn(),
  importFile: vi.fn(async () => ({ node: { name: 'Draft.docx' } })),
}))
vi.mock('../api', () => ({
  fileContentVersion: () => '1', importOfficeFile: mocks.importFile,
  fetchOfficeImportPreview: async () => ({ warnings: [], unsupported: [], targetName: mocks.node.name }),
}))
vi.mock('../cache', () => ({ forgetStaleDocCopies: mocks.forget }))
vi.mock('../availability', () => ({ useDocSchemaSupported: () => true, useFilesEnabled: () => true, useOfficeConversion: () => true }))
vi.mock('../useFilesNamespace', () => ({ useFilesNamespace: () => 'account' }))
vi.mock('../queries', () => ({ fileNodeQuery: () => ({}), filesQueryKeys: { node: () => ['node'] } }))
vi.mock('../operations', () => ({ refreshFiles: vi.fn() }))
vi.mock('../display', () => ({ fileKindLabel: () => 'Document' }))
vi.mock('../open', () => ({}))
vi.mock('../components/FilesTurnedOff', () => ({}))
vi.mock('../../../platform/SymbolView', () => ({ SymbolView: () => null }))
vi.mock('../../../mockup5/src/components/PrototypeUI', () => ({}))
vi.mock('../../../theme', () => ({ useAppTheme: () => ({}) }))
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ setQueryData: vi.fn() }),
  useQuery: () => ({ data: { node: mocks.node, uri: 'file:///cache/draft.docx' } }),
}))
vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => ({}), requireNativeViewManager: () => () => null,
}))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: { children: ReactNode }) => children }))
vi.mock('react-native', () => {
  const container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    Platform: { OS: 'ios' }, Modal: container, ScrollView: container, View: container, Text: container, ActivityIndicator: () => null,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
    Pressable: ({ children, onPress }: { children: ReactNode; onPress(): void }) => createElement('button', { onClick: onPress }, children),
  }
})

const { FileOfficePreviewScreen } = await import('./FileOfficePreviewScreen')

it('waits for the stale copy to be removed only after the import is confirmed', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const cleanup = Promise.withResolvers<void>()
  mocks.forget.mockReturnValueOnce(cleanup.promise)
  const props = {
    route: { params: { fileId: mocks.node.id } }, navigation: { setOptions: vi.fn(), replace: vi.fn() },
  } as unknown as ComponentProps<typeof FileOfficePreviewScreen>
  const tap = (label: string) => act(async () => {
    const button = [...host.querySelectorAll('button')].find((element) => element.textContent === label)
    button!.click()
  })
  try {
    act(() => root.render(<FileOfficePreviewScreen {...props} />))
    await tap('Edit in Pulpo')
    expect(mocks.forget).not.toHaveBeenCalled()
    await tap('Import')
    expect(mocks.forget).toHaveBeenCalledWith('account', [mocks.node])
    expect(mocks.importFile).not.toHaveBeenCalled()
    await act(async () => { cleanup.resolve() })
    expect(mocks.importFile).toHaveBeenCalledWith('id', 'reviewed')
    expect(props.navigation.replace).toHaveBeenCalledWith('FileDocument', expect.objectContaining({ fileId: 'id' }))
  } finally {
    act(() => root.unmount())
  }
})
