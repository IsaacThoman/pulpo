// Only the grid's short fallback labels. Univer supplies its own locale dictionaries.
export function ui(label: string, values: Record<string, string | number> = {}): string {
  return label.replace(/{{(\w+)}}/g, (_, key: string) => String(values[key] ?? ''))
}
