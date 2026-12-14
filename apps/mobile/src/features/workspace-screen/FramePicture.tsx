import { memo, useEffect, useRef, useState } from 'react'
import { Platform, StyleSheet } from 'react-native'
import { Image } from 'expo-image'
import { fetchWorkspaceScreenFrame } from './api'
import { deleteFrame, writeFrame } from './frameFiles'
import { addFrame, EMPTY_FRAME_LAYERS, frameFailed, frameInUse, frameLoaded } from './frameLayers'
import { startFrameLoop } from './frameLoop'
import { onNetworkReturn } from './network'

const SLOTS = [0, 1] as const
/** Android keeps its two image views and changes what they show; iOS gets a new view for every frame, as it always has. */
const KEEPS_VIEWS = Platform.OS === 'android'

/**
 * The picture of the workspace's screen, kept up to date while `active`. The frames are this
 * component's own state, so a new one redraws its two image views and nothing around them.
 */
export const FramePicture = memo(function FramePicture({ chatId, active, onConnection, onGone, onPicture }: {
  chatId: string
  /** Whether to keep asking for the picture; the last one stays while it is not. */
  active: boolean
  /** Requests started failing or stalling (false) or answer again (true). */
  onConnection: (connected: boolean) => void
  /** The workspace went away. */
  onGone: () => void
  /** A new picture is showing. */
  onPicture: () => void
}) {
  const [layers, setLayers] = useState(EMPTY_FRAME_LAYERS)
  const written = useRef(new Set<string>())

  useEffect(() => {
    for (const uri of written.current) {
      if (frameInUse(layers, uri)) continue
      deleteFrame(uri)
      written.current.delete(uri)
    }
  }, [layers])

  const shown = layers.front === null ? null : layers.slots[layers.front]
  useEffect(() => {
    if (shown) onPicture()
  }, [onPicture, shown])

  useEffect(() => {
    if (!active) return
    const loop = startFrameLoop({
      fetchFrame: (after, waitMs, signal) => fetchWorkspaceScreenFrame(chatId, after, waitMs, signal),
      onFrame: ({ bytes }) => {
        let uri: string
        try {
          uri = writeFrame(bytes)
        } catch {
          return
        }
        written.current.add(uri)
        setLayers((current) => addFrame(current, uri))
      },
      onGone,
      onConnection,
    })
    const stopListening = onNetworkReturn(loop.retryNow)
    return () => {
      stopListening()
      loop.stop()
      onConnection(true)
    }
  }, [active, chatId, onConnection, onGone])

  return (
    <>
      {SLOTS.map((slot) => {
        const uri = layers.slots[slot]
        if (!uri && !KEEPS_VIEWS) return null
        return (
          <Image
            accessible={false}
            cachePolicy="none"
            contentFit="fill"
            key={KEEPS_VIEWS ? slot : uri ?? slot}
            onError={() => { if (uri) setLayers((current) => frameFailed(current, uri)) }}
            onLoad={() => { if (uri) setLayers((current) => frameLoaded(current, uri)) }}
            source={uri ? { uri } : null}
            style={[StyleSheet.absoluteFill, slot !== layers.front && styles.hidden]}
            transition={0}
          />
        )
      })}
    </>
  )
})

const styles = StyleSheet.create({
  hidden: { opacity: 0 },
})
