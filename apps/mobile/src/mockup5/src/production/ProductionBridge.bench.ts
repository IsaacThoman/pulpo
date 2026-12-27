// From apps/mobile, run "npx vitest bench --run ProductionBridge".
import { randomUUID } from 'node:crypto'
import { bench, vi } from 'vitest'
import type { ServerChat } from '../../../types'
import { usePrototypeStore } from '../store/prototypeStore'
import { applyProductionChatList } from './ProductionBridge'

vi.mock('expo-crypto', () => ({ randomUUID }))
vi.mock('../../../data/queries', () => ({}))
vi.mock('../../../data/mutations', () => ({}))
vi.mock('../../../features/chat/api', () => ({}))
vi.mock('../../../data/database', () => ({}))
vi.mock('../../../store/preferences', () => ({}))
vi.mock('../../../store/session', () => ({}))
vi.mock('../../../api/client', () => ({}))
vi.mock('./AiIconAssets', () => ({}))

const namespace = 'bench'
const empty = { ...usePrototypeStore.getState(), productionNamespace: namespace, chats: [] }

for (const size of [0, 100, 1000, 5000, 10000]) {
  const summaries: ServerChat[] = Array.from({ length: size }, (_, i) => ({
    id: randomUUID(), title: `Chat ${i}`, modelId: 'model', pinned: i < 3, folderId: null,
    sortOrder: i, temporary: false, activeResponseId: null, activeBranchLeafId: randomUUID(),
    fileScopeIds: [], fileScopeAccess: {}, fileChangeMode: 'suggest', filesBrowseAllowed: false,
    createdAt: new Date(1798000000000 - i * 3600000).toISOString(),
    updatedAt: new Date(1798000010000 - i * 3600000).toISOString(),
  }))
  // SQLite and the network each deserialize their own copy. Keep setup outside the timed loop.
  const cached = applyProductionChatList(empty, namespace, structuredClone(summaries))
  const hydrated = { ...empty, ...cached }
  const options = { iterations: 11, time: 0, warmupIterations: 3, warmupTime: 0 }
  bench(`${size} cached chats`, () => {
    applyProductionChatList(hydrated, namespace, summaries)
  }, options)
  if (size === 5000) {
    bench('5000 incoming chats without cache', () => {
      applyProductionChatList(empty, namespace, summaries)
    }, options)
  }
}
