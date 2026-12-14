/**
 * Which picture of the workspace's screen each of the viewer's two image layers holds. A new frame
 * loads in the hidden layer and is shown once it is decoded, so the picture never blinks. A frame
 * that arrives while another is still loading waits for it (only the newest waits), so the picture
 * keeps changing even when frames come faster than they decode.
 */
export interface FrameLayers {
  /** The file each layer shows or is loading. */
  slots: readonly [string | null, string | null]
  /** The layer that is showing, once a first frame has loaded. */
  front: 0 | 1 | null
  /** The newest frame that came while the hidden layer was still loading one. */
  waiting: string | null
}

export const EMPTY_FRAME_LAYERS: FrameLayers = { slots: [null, null], front: null, waiting: null }

/** The layer a new frame loads in: the one that is not showing. */
function hiddenSlot(layers: FrameLayers): 0 | 1 {
  return layers.front === 0 ? 1 : 0
}

function withSlot(layers: FrameLayers, slot: 0 | 1, uri: string | null): FrameLayers['slots'] {
  return slot === 0 ? [uri, layers.slots[1]] : [layers.slots[0], uri]
}

/** A frame arrived: it loads in the hidden layer, or waits for the one loading there. */
export function addFrame(layers: FrameLayers, uri: string): FrameLayers {
  const slot = hiddenSlot(layers)
  if (layers.slots[slot]) return { ...layers, waiting: uri }
  return { ...layers, slots: withSlot(layers, slot, uri) }
}

/** The hidden layer decoded `uri`: it shows, and the layer it replaces takes the waiting frame. */
export function frameLoaded(layers: FrameLayers, uri: string): FrameLayers {
  const slot = hiddenSlot(layers)
  if (layers.slots[slot] !== uri) return layers
  const next = { ...layers, front: slot }
  return { slots: withSlot(next, hiddenSlot(next), layers.waiting), front: slot, waiting: null }
}

/** The hidden layer could not load `uri`: the waiting frame takes its place. */
export function frameFailed(layers: FrameLayers, uri: string): FrameLayers {
  const slot = hiddenSlot(layers)
  if (layers.slots[slot] !== uri) return layers
  return { slots: withSlot(layers, slot, layers.waiting), front: layers.front, waiting: null }
}

/** Whether `uri` is shown, loading or waiting, so its file must stay. */
export function frameInUse(layers: FrameLayers, uri: string): boolean {
  return layers.slots[0] === uri || layers.slots[1] === uri || layers.waiting === uri
}
