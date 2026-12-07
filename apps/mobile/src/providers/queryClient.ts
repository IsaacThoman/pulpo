import { QueryClient } from '@tanstack/react-query'
import { isNetworkError } from '../api/client'

let appQueryClient: QueryClient | null = null

/**
 * The app's one QueryClient. It is shared by the React tree (`AppProviders`) and by work that runs
 * without it, such as the Android assistant's headless JS task, so both read and invalidate the same
 * cache through the same realtime connection.
 */
export function getAppQueryClient(): QueryClient {
  appQueryClient ??= new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 20_000,
        gcTime: 24 * 60 * 60 * 1_000,
        retry: (failureCount, error) => failureCount < 2 && isNetworkError(error),
        networkMode: 'offlineFirst',
      },
      mutations: { retry: 0, networkMode: 'online' },
    },
  })
  return appQueryClient
}
