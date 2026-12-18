/**
 * Keep the engines behind the spreadsheet's lazy entry in both renderers. Group dependencies
 * with Univer to avoid an initialization cycle through SheetSurface. Split shared dependencies
 * by entry so importing one elsewhere cannot pull the whole engine onto the initial route.
 */
export const officeChunkGroups = [
  {
    name: 'vendor-univer',
    test: /[\\/]node_modules[\\/]@univerjs[\\/]/,
    priority: 10,
    entriesAware: true,
    // Leave tiny cross-app helpers (clsx, preload) in their normal shared chunks.
    minSize: 32_000,
    includeDependenciesRecursively: true,
  },
  {
    name: 'vendor-echarts',
    test: /[\\/]node_modules[\\/](?:echarts|zrender)[\\/]/,
    priority: 10,
    entriesAware: true,
    includeDependenciesRecursively: true,
  },
]
