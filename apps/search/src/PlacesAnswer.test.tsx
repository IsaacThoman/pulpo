// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlacesAnswer } from './PlacesAnswer'
import type { PlaceMapCenter, PlaceMapPin } from './PlacesMap'

vi.mock('./PlacesMap', () => ({
  default: ({ pins, onSearchArea }: { pins: PlaceMapPin[]; onSearchArea?: (center: PlaceMapCenter) => void }) => <section aria-label="Map of listed places">
    {pins.map(pin => <span key={pin.id}>{pin.name} ({pin.coordinates.join(', ')})</span>)}
    {onSearchArea && <button onClick={() => onSearchArea({ lat: 47.7, lng: -122.4 })}>Search this area</button>}
  </section>,
}))

const map = vi.hoisted(() => ({
  center: { lng: -122.34, lat: 47.6 },
  listeners: new Map<string, () => void>(),
}))
vi.mock('maplibre-gl', () => ({
  setWorkerUrl: vi.fn(),
  NavigationControl: class {},
  LngLatBounds: class { extend() {} },
  Marker: class {
    setLngLat() { return this }
    addTo() { return this }
    remove() {}
  },
  Map: class {
    keyboard = { disableRotation: vi.fn() }
    touchZoomRotate = { disableRotation: vi.fn() }
    getCanvas() { return document.createElement('canvas') }
    addControl() {}
    fitBounds() {}
    getCenter() {
      const { lng, lat } = map.center
      return { lng, lat, wrap: () => ({ lng: ((lng + 540) % 360) - 180, lat }) }
    }
    project(point: [number, number] | PlaceMapCenter) {
      const [lng, lat] = Array.isArray(point) ? point : [point.lng, point.lat]
      return { x: lng * 1_000, y: lat * 1_000 }
    }
    once(event: string, listener: () => void) { this.on(event, listener) }
    on(event: string, listener: () => void) { map.listeners.set(event, listener) }
    off(event: string) { map.listeners.delete(event) }
    remove() { map.listeners.clear() }
  },
}))

const style = 'https://tiles.openfreemap.org/styles/positron'
const places = [
  { name: 'Market Books', address: '1 Market St', coordinates: [47.6, -122.34] as [number, number], openNow: true,
    category: 'Bookshop', summary: 'Independent bookseller.', priceLevel: '$$', googlePlaceId: 'ChIJMarketBooks' },
  { name: 'City Books', address: '2 Union St', coordinates: [47.61, -122.33] as [number, number], openNow: false },
  { name: 'Travel Books', address: '3 Pine St' },
]

function showPlaces(onSearchArea?: (center: PlaceMapCenter) => void) {
  return render(<PlacesAnswer response={{ provider: 'firecrawl', results: places }} openNow={false} webExpanded={false}
    onWeb={vi.fn()} onSearchArea={onSearchArea} />)
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Places map disclosure', () => {
  it('shows published place details and links to the exact venue', () => {
    showPlaces()
    expect(screen.getByText('Independent bookseller.')).toBeDefined()
    expect(screen.getByText('Bookshop · $$')).toBeDefined()
    const listing = screen.getByRole('link', { name: 'Google Maps' }) as HTMLAnchorElement
    expect(new URL(listing.href).searchParams.get('query_place_id')).toBe('ChIJMarketBooks')
    const directions = screen.getAllByRole('link', { name: 'Directions' })[0] as HTMLAnchorElement
    expect(new URL(directions.href).searchParams.get('destination_place_id')).toBe('ChIJMarketBooks')
  })

  it.each(['', 'https://tiles.openfreemap.org.example.com/styles/positron', style + '?query=coffee'])('hides the map for a blank or unsupported style URL %j', url => {
    vi.stubEnv('VITE_SEARCH_PLACES_MAP_STYLE_URL', url)
    showPlaces()
    expect(screen.queryByRole('button', { name: 'Show map' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Market Books' })).toBeDefined()
  })

  it('mounts the map on request and keeps the pins synchronized with the displayed listings', async () => {
    vi.stubEnv('VITE_SEARCH_PLACES_MAP_STYLE_URL', style)
    showPlaces()
    const toggle = screen.getByRole('button', { name: 'Show map' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: 'Map of listed places' })).toBeNull()

    fireEvent.click(toggle)
    const map = await screen.findByRole('region', { name: 'Map of listed places' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(within(map).getByText('Market Books (-122.34, 47.6)')).toBeDefined()
    expect(within(map).getByText('City Books (-122.33, 47.61)')).toBeDefined()
    expect(within(map).queryByText(/Travel Books/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open now' }))
    expect(within(map).queryByText(/City Books/)).toBeNull()
    expect(screen.queryByRole('heading', { name: 'City Books' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Hide map' }))
    expect(screen.queryByRole('region', { name: 'Map of listed places' })).toBeNull()
    expect(document.activeElement).toBe(toggle)
    expect(screen.getByRole('heading', { name: 'Market Books' })).toBeDefined()
  })

  it('shows the default OpenFreeMap on desktop and forwards the search callback', async () => {
    vi.stubEnv('VITE_SEARCH_PLACES_MAP_STYLE_URL', undefined)
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(min-width: 900px)' })))
    const onSearchArea = vi.fn()
    showPlaces(onSearchArea)
    expect(screen.getByRole('button', { name: 'Hide map' }).getAttribute('aria-expanded')).toBe('true')
    const map = await screen.findByRole('region', { name: 'Map of listed places' })
    fireEvent.click(within(map).getByRole('button', { name: 'Search this area' }))
    expect(onSearchArea).toHaveBeenCalledWith({ lat: 47.7, lng: -122.4 })
  })

  it('hides the map and its toggle when no place is mappable', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    render(<PlacesAnswer response={{ provider: 'firecrawl', results: [places[2], { ...places[0], coordinates: [100, 2] }] }}
      openNow={false} webExpanded={false} onWeb={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /map/i })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Map of listed places' })).toBeNull()
  })

  it('updates all directions links and remembers the selected application', () => {
    const { unmount } = showPlaces()
    const directions = () => screen.getAllByRole('link', { name: 'Directions' }).map(link => new URL((link as HTMLAnchorElement).href))
    const picker = screen.getByRole('combobox', { name: 'Directions app' })
    fireEvent.change(picker, { target: { value: 'apple' } })
    expect(directions().every(url => url.origin === 'https://maps.apple.com')).toBe(true)
    expect(directions()[0].searchParams.get('destination')).toBe('47.6,-122.34')
    expect(directions()[2].searchParams.get('destination')).toBe('Travel Books, 3 Pine St')
    fireEvent.change(picker, { target: { value: 'osm' } })
    expect(directions().every(url => url.origin === 'https://www.openstreetmap.org')).toBe(true)
    expect(directions()[0].searchParams.get('to')).toBe('47.6,-122.34')
    expect(localStorage.getItem('pulpo-search-directions-app')).toBe('osm')
    unmount()
    showPlaces()
    expect(directions()[2].searchParams.get('to')).toBe('Travel Books, 3 Pine St')
    expect((screen.getByRole('combobox', { name: 'Directions app' }) as HTMLSelectElement).value).toBe('osm')
  })
})

it('offers area search after panning and sends the latest wrapped center', async () => {
  const { default: PlacesMap } = await vi.importActual<typeof import('./PlacesMap')>('./PlacesMap')
  const onSearchArea = vi.fn()
  map.center = { lat: 47.6, lng: -122.34 }
  const { unmount } = render(<PlacesMap styleUrl={style} onSearchArea={onSearchArea}
    pins={[{ id: 'books', rank: 1, name: 'Market Books', address: '1 Market St', coordinates: [-122.34, 47.6] }]} />)
  act(() => map.listeners.get('load')?.())
  const panTo = (lat: number, lng: number) => act(() => {
    map.center = { lat, lng }
    map.listeners.get('moveend')?.()
  })
  expect(screen.queryByRole('button', { name: 'Search this area' })).toBeNull()
  panTo(47.61, -122.34)
  expect(screen.queryByRole('button', { name: 'Search this area' })).toBeNull()
  panTo(47.75, -122.34)
  expect(screen.getByRole('button', { name: 'Search this area' })).toBeDefined()
  panTo(47.8, 238)
  fireEvent.click(screen.getByRole('button', { name: 'Search this area' }))
  expect(onSearchArea).toHaveBeenCalledOnce()
  expect(onSearchArea).toHaveBeenCalledWith({ lat: 47.8, lng: -122 })
  panTo(47.6, -122.34)
  expect(screen.queryByRole('button', { name: 'Search this area' })).toBeNull()
  unmount()
  expect(map.listeners.size).toBe(0)
})
