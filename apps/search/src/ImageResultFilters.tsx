import { ChevronDown, ListFilter } from 'lucide-react'
import { useId, useRef } from 'react'
import {
  defaultImageRefinements, hasDimensionFilters, hasImageRefinements, imageAspects, imageColors, imageFileTypes, imageOrders, imageResolutions, imageSizes, type ImageRefinements,
} from './image-refinements'

interface ImageResultFiltersProps {
  value: ImageRefinements
  update: (value: ImageRefinements) => void
  shown: number
  total: number
  matches: number
  withoutDimensions: number
  hasSourceDates: boolean
  sources: Array<[string, number]>
}

function ImageFilterSelect<T extends string>({ id, label, value, options, update, hint }: {
  id: string
  label: string
  value: T
  options: ReadonlyArray<readonly [T, string]>
  update: (value: T) => void
  hint?: string
}) {
  return <div className="filter-field">
    <label htmlFor={id}>{label}</label>
    <span className="filter-select">
      <select id={id} value={value} aria-describedby={hint} onChange={event => {
        const selected = options.find(([option]) => option === event.target.value)
        if (selected) update(selected[0])
      }}>
        {options.map(([option, name]) => <option key={option} value={option}>{name}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </span>
  </div>
}

export function ImageResultFilters({ value, update, shown, total, matches, withoutDimensions, hasSourceDates, sources }: ImageResultFiltersProps) {
  const fieldset = useRef<HTMLFieldSetElement>(null)
  const id = useId()
  const active = hasImageRefinements(value)
  const hasDimensions = withoutDimensions < total
  const showDimensions = hasDimensions || hasDimensionFilters(value)
  const showSources = sources.length > 1 || Boolean(value.source)
  const orders = imageOrders.filter(([order]) => (
    order === 'relevance' || order === value.order || (order === 'largest' ? hasDimensions : hasSourceDates)
  ))

  if (!active && !showDimensions && !showSources && orders.length < 2 && total < 2) return null

  const controls = (
    <fieldset className="image-refinements" ref={fieldset}>
      <legend className="sr-only">Filter these results</legend>
      <div className="image-refinement-fields">
        {showDimensions && <>
          <ImageFilterSelect id={id + '-size'} label="Size" value={value.size} options={imageSizes}
            hint={id + '-hint'} update={size => update({ ...value, size })} />
          <ImageFilterSelect id={id + '-aspect'} label="Aspect ratio" value={value.aspect === 'tall' ? 'portrait' : value.aspect}
            options={imageAspects} update={aspect => update({ ...value, aspect })} />
          <ImageFilterSelect id={id + '-resolution'} label="Minimum resolution" value={value.resolution ?? 'any'} options={imageResolutions}
            hint={id + '-hint'} update={resolution => update({ ...value, resolution })} />
        </>}
        <ImageFilterSelect id={id + '-color'} label="Color" value={value.color ?? 'any'} options={imageColors}
          hint={id + '-color-hint'} update={color => update({ ...value, color })} />
        <ImageFilterSelect id={id + '-file-type'} label="File type" value={value.fileType ?? 'any'} options={imageFileTypes}
          update={fileType => update({ ...value, fileType })} />
        {showSources && (
          <div className="filter-field">
            <label htmlFor={id + '-source'}>Source</label>
            <span className="filter-select">
              <select id={id + '-source'} value={value.source} onChange={event => update({ ...value, source: event.target.value })}>
                <option value="">All sources</option>
                {value.source && !sources.some(([host]) => host === value.source) && <option value={value.source}>{value.source} (0)</option>}
                {sources.map(([host, count]) => <option key={host} value={host}>{host} ({count})</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
          </div>
        )}
        {orders.length > 1 && <ImageFilterSelect id={id + '-order'} label="Order" value={value.order}
          options={orders} update={order => update({ ...value, order })} />}
      </div>
      {showDimensions && <span id={id + '-hint'} className="sr-only">Size and resolution are measured along the longest side.</span>}
      <span id={id + '-color-hint'} className="sr-only">Uses source color labels and descriptions.</span>
      {(active || shown < total) && <div className="image-refinement-status">
        <p className="image-refinement-summary">
          {shown} of {total} {total === 1 ? 'image' : 'images'} shown
          {matches > shown && matches < total && ' · ' + matches + ' match'}
          {hasDimensionFilters(value) && withoutDimensions > 0 && ' · ' + withoutDimensions + ' without reported dimensions'}
        </p>
        {active && <button type="button" className="text-button image-refinement-clear" onClick={() => {
          fieldset.current?.querySelector('select')?.focus()
          update(defaultImageRefinements)
        }}>Clear image filters</button>}
      </div>}
    </fieldset>
  )
  return <details className="image-refinements-menu" onKeyDown={event => {
    const menu = event.currentTarget
    if (event.key !== 'Escape' || !menu.open) return
    menu.open = false
    menu.querySelector('summary')?.focus()
  }}>
    <summary className="text-button" aria-label={active ? 'Image filters applied' : 'Refine images'}>
      <ListFilter className="image-refinement-icon" size={15} aria-hidden="true" />
      <span className="image-refinement-label">{active ? 'Image filters applied' : 'Refine images'}</span>
      <span className="image-refinement-short" aria-hidden="true">{active ? 'Filters on' : 'Refine'}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    {controls}
  </details>
}
