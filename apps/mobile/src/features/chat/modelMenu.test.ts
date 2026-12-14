import { describe, expect, it } from 'vitest'
import { FAVORITES_SECTION, resolveModelMenu, searchModelSections } from './modelMenu'
const models = Array.from({ length: 12 }, (_, i) => ({ id: String(i), providerGroupId: i < 8 ? 'lab-a' : 'lab-b', lab: i < 8 ? 'Lab A' : 'Lab B' }))
describe('shared native model menu', () => {
  it('shows all ordered favorites without inserting the current model or arbitrary alternatives', () => {
    const ids = ['11', '8', '7', '5', '3', '1', '0']
    expect(resolveModelMenu(models, [...ids, 'missing', '11'], [], FAVORITES_SECTION).visibleModels.map(m => m.id)).toEqual(ids)
    expect(resolveModelMenu(models, [], [], FAVORITES_SECTION).visibleModels).toEqual([])
  })
  it('honors provider order and exposes every model in the selected lab', () => {
    const menu = resolveModelMenu(models, [], ['lab-b', 'missing', 'lab-a'], 'lab-a')
    expect(menu.sections.map(s => s.id)).toEqual([FAVORITES_SECTION, 'lab-b', 'lab-a'])
    expect(menu.sectionLabel).toBe('Lab A')
    expect(menu.visibleModels.map(m => m.id)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7'])
  })
  it('returns to Favorites when a lab disappears and distinguishes labs with identical names', () => {
    expect(resolveModelMenu(models, ['11'], [], 'removed').visibleModels.map(m => m.id)).toEqual(['11'])
    const sameNames = models.map(m => ({ ...m, lab: 'Shared name' }))
    expect(resolveModelMenu(sameNames, [], [], 'lab-b').visibleModels.map(m => m.id)).toEqual(['8', '9', '10', '11'])
  })
})
describe('model search', () => {
  const catalog = [
    { id: 'a1', name: 'GPT-5 Mini', providerGroupId: 'openai', lab: 'OpenAI' },
    { id: 'b1', name: 'Claude Sonnet', providerGroupId: 'anthropic', lab: 'Anthropic' },
    { id: 'a2', name: 'GPT-5', providerGroupId: 'openai', lab: 'OpenAI' },
    { id: 'c1', name: 'Gemini Flash', providerGroupId: 'google', lab: 'Google' },
  ]
  it('lists the whole catalog by lab in the saved lab order when the query is empty', () => {
    const sections = searchModelSections(catalog, ['google'], '  ')
    expect(sections.map(s => [s.id, s.label, s.models.map(m => m.id)])).toEqual([
      ['google', 'Google', ['c1']], ['openai', 'OpenAI', ['a1', 'a2']], ['anthropic', 'Anthropic', ['b1']],
    ])
  })
  it('matches every word against the model and lab names, ignoring case, and drops empty labs', () => {
    expect(searchModelSections(catalog, [], 'gpt MINI').map(s => s.models.map(m => m.id))).toEqual([['a1']])
    expect(searchModelSections(catalog, [], 'openai 5').map(s => s.models.map(m => m.id))).toEqual([['a1', 'a2']])
    expect(searchModelSections(catalog, [], 'llama')).toEqual([])
  })
})
