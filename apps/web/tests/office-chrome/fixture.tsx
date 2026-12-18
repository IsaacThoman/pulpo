import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AlignLeft, Baseline, Bold, Highlighter, Italic, Table } from 'lucide-react'
import '../../src/index.css'
import '../../src/i18n'
import { DropdownMenuItem } from '../../src/components/ui/dropdown-menu'
import { TooltipProvider } from '../../src/components/ui/tooltip'
import { ColorPicker } from '../../src/features/office/chrome/ColorPicker'
import { FontPicker, FontSizeInput } from '../../src/features/office/chrome/FontPicker'
import { MenuBar } from '../../src/features/office/chrome/MenuBar'
import type { OfficeMenu } from '../../src/features/office/chrome/menu-model'
import { ModeSwitch } from '../../src/features/office/chrome/ModeSwitch'
import type { OfficeEditMode } from '../../src/features/office/chrome/modes'
import { Toolbar, ToolbarButton, ToolbarSelect, ToolbarSeparator, ToolbarSplitButton } from '../../src/features/office/chrome/Toolbar'
import { ZoomSelect } from '../../src/features/office/chrome/ZoomSelect'

// The shared Office chrome on its own, at the width given by ?width= (the side panel is 320 px).
const width = new URLSearchParams(location.search).get('width')
if (new URLSearchParams(location.search).has('dark')) document.documentElement.classList.add('dark')

export function Fixture() {
  const [log, setLog] = useState<string[]>([])
  const [bold, setBold] = useState(false)
  const [color, setColor] = useState<string | null>(null)
  const [highlight, setHighlight] = useState<string | null>('#FFFF00')
  const [font, setFont] = useState('Calibri')
  const [size, setSize] = useState<number | null>(11)
  const [zoom, setZoom] = useState<number | string>(100)
  const [style, setStyle] = useState('normal')
  const [mode, setMode] = useState<OfficeEditMode>('editing')
  const run = (name: string) => () => setLog((entries) => [...entries, name])
  const menus: OfficeMenu[] = [
    { id: 'file', label: 'File', items: [
      { id: 'rename', label: 'Rename', onSelect: run('rename') },
      { type: 'submenu', id: 'download', label: 'Download', items: [
        { id: 'docx', label: 'Microsoft Word (.docx)', onSelect: run('download-docx') },
        { id: 'pdf', label: 'PDF document (.pdf)', onSelect: run('download-pdf') },
      ] },
    ] },
    { id: 'edit', label: 'Edit', items: [{ id: 'undo', label: 'Undo', shortcut: 'Ctrl+Z', onSelect: run('undo') }, { id: 'redo', label: 'Redo', disabled: true, onSelect: run('redo') }] },
    { id: 'view', label: 'View', items: [{ id: 'ruler', label: 'Show ruler', checked: true, onSelect: run('ruler') }] },
    { id: 'insert', label: 'Insert', items: [{ id: 'table', label: 'Table', icon: Table, onSelect: run('table') }] },
    { id: 'format', label: 'Format', items: [{ id: 'bold', label: 'Bold', keywords: ['strong'], onSelect: run('bold') }] },
  ]
  return (
    <TooltipProvider>
      <div data-office-editor="document" className="@container/office flex h-screen flex-col bg-background text-foreground" style={{ width: width ? `${width}px` : undefined }}>
        <header className="@container/header flex items-center gap-1.5 border-b px-4 py-1.5">
          <span className="min-w-0 flex-1 truncate text-lg font-semibold">Fixture</span>
          <ModeSwitch mode={mode} onChange={(next) => { setMode(next); run(`mode-${next}`)() }} />
        </header>
        <div className="flex shrink-0 items-center border-b px-2 py-0.5"><MenuBar menus={menus} /></div>
        <div className="flex shrink-0 items-center border-b px-2 py-1">
          <Toolbar label="Formatting">
            <ZoomSelect value={zoom} onChange={setZoom} fits={[{ value: 'page-width', label: 'Fit width' }]} percent={zoom === 'page-width' ? 87 : undefined} />
            <ToolbarSeparator />
            <ToolbarSelect label="Style" value={style} onChange={setStyle} options={[{ value: 'normal', label: 'Normal text' }, { value: 'h1', label: 'Heading 1' }]} />
            <FontPicker value={font} onChange={setFont} />
            <FontSizeInput value={size} onChange={setSize} />
            <ToolbarSeparator />
            <ToolbarButton label="Bold" shortcut={{ label: 'Ctrl+B' }} active={bold} onClick={() => setBold(!bold)}><Bold /></ToolbarButton>
            <ToolbarButton label="Italic" disabled onClick={run('italic')}><Italic /></ToolbarButton>
            <ColorPicker label="Text color" icon={<Baseline />} value={color} onChange={setColor} resetLabel="Automatic" />
            <ColorPicker label="Highlight color" icon={<Highlighter />} value={highlight} onChange={setHighlight} resetLabel="None" />
            <ToolbarSplitButton label="Align left" menuLabel="Alignment" onClick={run('align-left')} menu={<DropdownMenuItem onSelect={run('align-center')}>Center</DropdownMenuItem>}><AlignLeft /></ToolbarSplitButton>
          </Toolbar>
        </div>
        <textarea aria-label="Body" className="m-4 flex-1 rounded border p-2" />
        <output data-testid="state" className="block px-4 text-xs break-all text-muted-foreground">{JSON.stringify({ log, bold, color, highlight, font, size, zoom, style, mode })}</output>
      </div>
    </TooltipProvider>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Fixture /></StrictMode>)
