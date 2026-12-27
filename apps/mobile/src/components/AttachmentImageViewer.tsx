import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'
import { AppPressable } from '../platform/AppPressable'
import {
  Button as SwiftUIButton,
  Host as SwiftUIHost,
  Text as SwiftUIText,
  VStack as SwiftUIVStack,
} from '@expo/ui/swift-ui'
import {
  accessibilityLabel,
  buttonBorderShape,
  controlSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  truncationMode,
} from '@expo/ui/swift-ui/modifiers'
import { glassButtonStyle } from '../platform/glass'
import { MaterialIconButton } from '../platform/MaterialUI'
import { StatusBar } from 'expo-status-bar'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Reanimated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import RefreshCw from 'lucide-react-native/icons/refresh-cw'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GlassIconButton } from './GlassIconButton'
import { fittedFullscreenImageFrame, type AttachmentPreviewFrame } from '../features/chat/attachmentPreviewPolicy'
import {
  classifyImageDrag,
  fittedImageSize,
  IMAGE_DRAG_DISMISS,
  IMAGE_DRAG_PAGE,
  IMAGE_DRAG_UNDECIDED,
  IMAGE_DRAG_ZOOM_PAN,
  IMAGE_TAP_MAX_DISTANCE,
  IMAGE_ZOOM_THRESHOLD,
  mountedPages,
  originTransform,
  pagerDragOffset,
  settledPage,
} from '../features/chat/imagePager'
import { clampTransform, DOUBLE_TAP_ZOOM, pinchTransform, type Point, type ViewTransform } from '../features/workspace-screen/geometry'
import { animateImageTransition, supportsNativeImageTransition } from '../native/attachmentPreview'

export interface AttachmentImagePreviewItem {
  id: string
  name: string
  uri?: string
  mimeType?: string
}

export interface AttachmentImageTransitionOrigin extends AttachmentPreviewFrame {
  cornerRadius: number
  imageHeight: number
  imageWidth: number
  itemId: string
  sourceNativeId?: string
  uri?: string
}

interface AttachmentImageViewerProps {
  initialIndex: number
  items: AttachmentImagePreviewItem[]
  onClose: () => void
  /** Saves the image to the device; resolves whether it was saved. Android shows it in the top bar. */
  onSave?: (item: AttachmentImagePreviewItem) => Promise<boolean>
  onShare: (item: AttachmentImagePreviewItem) => void
  origin?: AttachmentImageTransitionOrigin
  reduceMotion?: boolean
  reduceTransparency?: boolean
  resolveUri: (item: AttachmentImagePreviewItem) => Promise<string>
  /**
   * Android: a small preview already on the device (`cached`) or fetched (`load`), shown at once
   * while the full-resolution image downloads.
   */
  thumbnail?: AttachmentImageThumbnailSource
  /** What the save button does, such as "Save to gallery". */
  saveLabel?: string
  visible: boolean
}

export interface AttachmentImageThumbnailSource {
  cached: (item: AttachmentImagePreviewItem) => string | undefined
  load: (item: AttachmentImagePreviewItem) => Promise<string | undefined>
}

function GalleryMetadata({ count, name, onPress, reduceTransparency }: {
  count?: string
  name: string
  onPress: () => void
  reduceTransparency: boolean
}) {
  const label = `${name}${count ? `, ${count}` : ''}. Hide preview controls`
  const controlMaxWidth = Platform.OS === 'ios' && Platform.isPad ? 360 : 230
  const textMaxWidth = controlMaxWidth - 32
  if (Platform.OS === 'ios' && !reduceTransparency) {
    return (
      <View style={styles.metadataSlot}>
        <SwiftUIHost colorScheme="dark" matchContents style={[styles.metadataNativeHost, { maxWidth: controlMaxWidth }]}>
          <SwiftUIButton
            onPress={onPress}
            modifiers={[
              buttonBorderShape('capsule'),
              controlSize('regular'),
              frame({ minHeight: 44 }),
              accessibilityLabel(label),
              ...glassButtonStyle('glass'),
            ]}
          >
            <SwiftUIVStack alignment="center" spacing={1}>
              <SwiftUIText modifiers={[
                font({ textStyle: 'subheadline', weight: 'semibold' }),
                frame({ maxWidth: textMaxWidth }),
                lineLimit(1),
                truncationMode('middle'),
              ]}>{name}</SwiftUIText>
              {count ? <SwiftUIText modifiers={[font({ textStyle: 'caption2' }), foregroundStyle('secondary'), lineLimit(1)]}>{count}</SwiftUIText> : null}
            </SwiftUIVStack>
          </SwiftUIButton>
        </SwiftUIHost>
      </View>
    )
  }
  return (
    <AppPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.metadataGlass, styles.metadataFallback, pressed && styles.metadataPressed]}
    >
      <View pointerEvents="none" style={styles.titleBlock}>
        <Text numberOfLines={1} style={styles.title}>{name}</Text>
        {count ? <Text style={styles.count}>{count}</Text> : null}
      </View>
    </AppPressable>
  )
}

/** Android fades the viewer as the image is dragged away and flings it off on release; iOS keeps its dismissal as it was. */
const DRAG_DISMISS_FEEDBACK = Platform.OS === 'android'
/**
 * Android pages with its own gestures, so a pinch is never taken by the pager and a zoomed image
 * at its edge carries on to the next one; a zoomed image glides on after a flick. It opens from
 * the thumbnail and closes quickly, with Material's emphasized easing.
 */
const ANDROID_GALLERY = Platform.OS === 'android'
const EMPHASIZED_DECELERATE = Easing.bezier(0.05, 0.7, 0.1, 1)
const EMPHASIZED_ACCELERATE = Easing.bezier(0.3, 0, 0.8, 0.15)
const ANDROID_OPEN_MS = 300
const ANDROID_CLOSE_MS = 200
const FULL_IMAGE_FADE_MS = 150

/** The Android pager's handlers for one image: worklets that move and settle the pages. */
interface ImagePagerControls {
  /** Whether this is the image on screen. */
  active: boolean
  drag: (dx: number) => void
  release: (dx: number, velocity: number) => void
  /** For screen readers, which cannot swipe between images. */
  next?: () => void
  previous?: () => void
}

function ZoomableImage({
  chromeVisible,
  dismissOffset,
  height,
  item,
  onChromeToggle,
  onDismiss,
  onResolved,
  onZoomChange,
  pager,
  reduceMotion,
  resolveUri,
  thumbnail,
  thumbnailUri,
  width,
}: {
  chromeVisible: boolean
  /** How far the image is dragged towards dismissal, for the viewer to fade its backdrop. */
  dismissOffset: SharedValue<number>
  height: number
  item: AttachmentImagePreviewItem
  onChromeToggle: () => void
  onDismiss: () => void
  onResolved: (itemId: string, uri: string) => void
  onZoomChange: (zoomed: boolean) => void
  pager?: ImagePagerControls
  reduceMotion: boolean
  resolveUri: (item: AttachmentImagePreviewItem) => Promise<string>
  thumbnail?: AttachmentImageThumbnailSource
  /** The thumbnail the viewer was opened from, when it shows this image. */
  thumbnailUri?: string
  width: number
}) {
  const [uri, setUri] = useState(item.uri ?? '')
  const [placeholder, setPlaceholder] = useState(() => item.uri ? undefined : thumbnailUri ?? thumbnail?.cached(item))
  const [fullImageShown, setFullImageShown] = useState(false)
  const fullImageShownRef = useRef(false)
  const fullImageOpacity = useSharedValue(placeholder ? 0 : 1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryRevision, setRetryRevision] = useState(0)
  const [zoomMode, setZoomMode] = useState(false)
  const sourceSizeRef = useRef<{ width: number; height: number } | null>(null)
  const scale = useSharedValue(1)
  const translateX = useSharedValue(0)
  const translateY = useSharedValue(0)
  const savedX = useSharedValue(0)
  const savedY = useSharedValue(0)
  const fittedWidth = useSharedValue(width)
  const fittedHeight = useSharedValue(height)
  const pinchStart = useSharedValue<ViewTransform>({ scale: 1, x: 0, y: 0 })
  const pinchFocus = useSharedValue<Point>({ x: 0, y: 0 })
  const pinchScale = useSharedValue(1)
  const panX = useSharedValue(0)
  const panY = useSharedValue(0)
  const panOriginX = useSharedValue(0)
  const panOriginY = useSharedValue(0)
  const twoFingers = useSharedValue(0)
  const pinching = useSharedValue(false)
  const twoFingerPanning = useSharedValue(false)
  const multiTouchActive = useSharedValue(false)
  const dragMode = useSharedValue(IMAGE_DRAG_UNDECIDED)
  /** How far a zoomed image is dragged past its side edge, which moves the pager instead. */
  const pageOverflow = useSharedValue(0)

  const syncFittedSize = useCallback((source: { width?: number; height?: number }) => {
    const fitted = fittedImageSize({ width, height }, source)
    if (!fitted) return
    sourceSizeRef.current = { width: source.width!, height: source.height! }
    fittedWidth.value = fitted.width
    fittedHeight.value = fitted.height
  }, [fittedHeight, fittedWidth, height, width])

  useEffect(() => {
    const fitted = sourceSizeRef.current
      ? fittedImageSize({ width, height }, sourceSizeRef.current)
      : { width, height }
    if (!fitted) return
    fittedWidth.value = fitted.width
    fittedHeight.value = fitted.height
  }, [fittedHeight, fittedWidth, height, width])

  useEffect(() => {
    if (item.uri || placeholder || !thumbnail) return
    let cancelled = false
    void thumbnail.load(item).then((found) => {
      // Too late once the full image is on screen.
      if (cancelled || !found || fullImageShownRef.current) return
      fullImageOpacity.value = 0
      setPlaceholder(found)
    })
    return () => { cancelled = true }
  }, [fullImageOpacity, item, placeholder, thumbnail])

  useEffect(() => {
    let cancelled = false
    setUri(item.uri ?? '')
    setLoading(true)
    setError(null)
    if (item.uri) return () => { cancelled = true }
    void resolveUri(item).then((resolved) => {
      if (!cancelled) setUri(resolved)
    }).catch((cause) => {
      if (!cancelled) {
        setError(cause instanceof Error ? cause.message : 'The full-resolution image could not be loaded.')
        setLoading(false)
      }
    })
    return () => { cancelled = true }
  }, [item, resolveUri, retryRevision])

  const pagerActive = pager?.active
  useEffect(() => {
    // An image paged away from keeps its zoom while it slides off, and is unzoomed when it is back.
    if (pagerActive === false) return
    cancelAnimation(scale)
    cancelAnimation(translateX)
    cancelAnimation(translateY)
    scale.value = 1
    translateX.value = 0
    translateY.value = 0
    savedX.value = 0
    savedY.value = 0
    dragMode.value = IMAGE_DRAG_UNDECIDED
    pageOverflow.value = 0
    setZoomMode(false)
    onZoomChange(false)
  }, [dragMode, item.id, onZoomChange, pageOverflow, pagerActive, savedX, savedY, scale, translateX, translateY])

  const updateZoomMode = useCallback((nextZoomMode: boolean) => {
    setZoomMode(nextZoomMode)
    onZoomChange(nextZoomMode)
  }, [onZoomChange])

  const imageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }))
  const fullImageStyle = useAnimatedStyle(() => ({ opacity: fullImageOpacity.value }))
  const showFullImage = useCallback(() => {
    fullImageShownRef.current = true
    setFullImageShown(true)
  }, [])
  // Worklets of the Android pager, taken out so the gestures capture only what they call.
  const hasPager = Boolean(pager)
  const pagerDrag = pager?.drag
  const pagerRelease = pager?.release
  // Android decides zoom-pan vs page-turn vs dismiss on the UI thread, so gesture handlers stay
  // attached across zoom changes; iOS keeps zoomMode gating so FlatList owns unzoomed swipes.
  const iosZoomEnabled = hasPager ? false : zoomMode

  const gestures = useMemo(() => {
    const beginTwoFingers = (x: number, y: number) => {
      'worklet'
      multiTouchActive.value = true
      if (twoFingers.value === 0) {
        cancelAnimation(scale)
        cancelAnimation(translateX)
        cancelAnimation(translateY)
        if (ANDROID_GALLERY) {
          if (dragMode.value === IMAGE_DRAG_DISMISS && dismissOffset.value !== 0) {
            translateY.value = 0
            dismissOffset.value = 0
          }
          dragMode.value = IMAGE_DRAG_UNDECIDED
          pageOverflow.value = 0
          // Two fingers zoom: a page turn the first finger began goes back.
          if (pagerRelease) pagerRelease(0, 0)
        }
        pinchStart.value = { scale: scale.value, x: translateX.value, y: translateY.value }
        pinchFocus.value = { x, y }
        pinchScale.value = 1
        panX.value = 0
        panY.value = 0
      }
      twoFingers.value += 1
    }
    const applyTwoFingers = () => {
      'worklet'
      // The point of the image between the fingers stays between them as they spread and move.
      const next = pinchTransform(
        pinchStart.value,
        pinchFocus.value,
        { x: pinchFocus.value.x + panX.value, y: pinchFocus.value.y + panY.value },
        pinchScale.value,
        { width, height },
        { width: fittedWidth.value, height: fittedHeight.value },
      )
      scale.value = next.scale
      translateX.value = next.x
      translateY.value = next.y
    }
    const endTwoFingers = () => {
      'worklet'
      const remaining = Math.max(0, twoFingers.value - 1)
      twoFingers.value = remaining
      if (remaining > 0) return
      if (scale.value < 1.04) {
        scale.value = reduceMotion ? 1 : withTiming(1)
        translateX.value = reduceMotion ? 0 : withTiming(0)
        translateY.value = reduceMotion ? 0 : withTiming(0)
        savedX.value = 0
        savedY.value = 0
        runOnJS(updateZoomMode)(false)
      } else {
        savedX.value = translateX.value
        savedY.value = translateY.value
        runOnJS(updateZoomMode)(true)
      }
    }

    const pinch = Gesture.Pinch()
      .onStart((event) => {
        pinching.value = true
        beginTwoFingers(event.focalX, event.focalY)
      })
      .onUpdate((event) => {
        // Android's ScaleGestureDetector stays active until the last finger lifts and jumps
        // focalX/Y to the single remaining finger; ignore updates once fewer than two remain.
        if (event.numberOfPointers < 2) return
        pinchScale.value = event.scale
        applyTwoFingers()
      })
      .onFinalize(() => {
        if (!pinching.value) return
        pinching.value = false
        endTwoFingers()
      })

    const twoFingerPan = Gesture.Pan()
      .minPointers(2)
      .onStart((event) => {
        twoFingerPanning.value = true
        const startedFresh = twoFingers.value === 0
        beginTwoFingers(event.x - event.translationX, event.y - event.translationY)
        panOriginX.value = startedFresh ? 0 : event.translationX
        panOriginY.value = startedFresh ? 0 : event.translationY
      })
      .onUpdate((event) => {
        if (event.numberOfPointers < 2) return
        panX.value = event.translationX - panOriginX.value
        panY.value = event.translationY - panOriginY.value
        applyTwoFingers()
      })
      .onFinalize(() => {
        if (!twoFingerPanning.value) return
        twoFingerPanning.value = false
        endTwoFingers()
      })

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDistance(IMAGE_TAP_MAX_DISTANCE)
      .maxDelay(250)
      .onTouchesDown((event) => {
        if (event.allTouches.length > 1) multiTouchActive.value = true
      })
      .onEnd((event, success) => {
        if (!success || multiTouchActive.value || twoFingers.value > 0) return
        if (ANDROID_GALLERY) {
          cancelAnimation(scale)
          cancelAnimation(translateX)
          cancelAnimation(translateY)
        }
        const zooming = scale.value <= IMAGE_ZOOM_THRESHOLD
        const current = { scale: scale.value, x: translateX.value, y: translateY.value }
        // Zooming in keeps the tapped point under the finger; zooming out recentres the image.
        const next = zooming
          ? pinchTransform(current, { x: event.x, y: event.y }, { x: event.x, y: event.y }, DOUBLE_TAP_ZOOM / current.scale, { width, height }, { width: fittedWidth.value, height: fittedHeight.value })
          : { scale: 1, x: 0, y: 0 }
        scale.value = reduceMotion ? next.scale : withTiming(next.scale, { duration: 180 })
        translateX.value = reduceMotion ? next.x : withTiming(next.x, { duration: 180 })
        translateY.value = reduceMotion ? next.y : withTiming(next.y, { duration: 180 })
        savedX.value = next.x
        savedY.value = next.y
        runOnJS(updateZoomMode)(zooming)
      })
    const singleTap = Gesture.Tap()
      .numberOfTaps(1)
      .maxDistance(IMAGE_TAP_MAX_DISTANCE)
      .onTouchesDown((event) => {
        if (event.allTouches.length === 1 && twoFingers.value === 0) multiTouchActive.value = false
        else multiTouchActive.value = true
      })
      .onEnd((_event, success) => {
        if (!success || multiTouchActive.value || twoFingers.value > 0) return
        runOnJS(onChromeToggle)()
      })
    const taps = Gesture.Exclusive(doubleTap, singleTap)
    const twoFingerGestures = Gesture.Simultaneous(pinch, twoFingerPan)

    if (hasPager) {
      // Android: one UI-thread pan handles zoomed panning, 1x paging, and 1x drag-to-dismiss
      // without waiting on JS state updates between gestures.
      const oneFingerPan = Gesture.Pan()
        .maxPointers(1)
        .minDistance(5)
        .onBegin(() => {
          dragMode.value = IMAGE_DRAG_UNDECIDED
          pageOverflow.value = 0
          if (scale.value > IMAGE_ZOOM_THRESHOLD) {
            cancelAnimation(translateX)
            cancelAnimation(translateY)
          }
          savedX.value = translateX.value
          savedY.value = translateY.value
        })
        .onUpdate((event) => {
          if (twoFingers.value > 0 || event.numberOfPointers > 1) return
          if (dragMode.value === IMAGE_DRAG_UNDECIDED) {
            const nextMode = classifyImageDrag(scale.value, event.translationX, event.translationY)
            if (nextMode === IMAGE_DRAG_UNDECIDED) return
            dragMode.value = nextMode
          }
          if (dragMode.value === IMAGE_DRAG_ZOOM_PAN) {
            const rawX = savedX.value + event.translationX
            const next = clampTransform(
              { scale: scale.value, x: rawX, y: savedY.value + event.translationY },
              { width, height },
              { width: fittedWidth.value, height: fittedHeight.value },
            )
            translateX.value = next.x
            translateY.value = next.y
            // Past the image's side edge, the drag moves on to the neighbouring image.
            if (pagerDrag) {
              pageOverflow.value = rawX - next.x
              pagerDrag(pageOverflow.value)
            }
            return
          }
          if (dragMode.value === IMAGE_DRAG_PAGE) {
            if (pagerDrag) pagerDrag(event.translationX)
            return
          }
          translateY.value = event.translationY
          if (DRAG_DISMISS_FEEDBACK) dismissOffset.value = event.translationY
        })
        .onEnd((event, success) => {
          const mode = dragMode.value
          dragMode.value = IMAGE_DRAG_UNDECIDED
          const cleanEnd = success && twoFingers.value === 0
          if (mode === IMAGE_DRAG_ZOOM_PAN) {
            if (pagerRelease && pageOverflow.value !== 0) {
              // A second finger cancels the drag: the page goes back rather than turning.
              pagerRelease(cleanEnd ? pageOverflow.value : 0, cleanEnd ? event.velocityX : 0)
              pageOverflow.value = 0
              savedX.value = translateX.value
              savedY.value = translateY.value
              return
            }
            if (cleanEnd) {
              // The image glides on after a flick, stopping at its edges.
              const bounds = clampTransform(
                { scale: scale.value, x: Number.MAX_VALUE, y: Number.MAX_VALUE },
                { width, height },
                { width: fittedWidth.value, height: fittedHeight.value },
              )
              if (Math.abs(event.velocityX) > 20) translateX.value = withDecay({ velocity: event.velocityX, clamp: [-bounds.x, bounds.x] })
              if (Math.abs(event.velocityY) > 20) translateY.value = withDecay({ velocity: event.velocityY, clamp: [-bounds.y, bounds.y] })
            }
            savedX.value = translateX.value
            savedY.value = translateY.value
            return
          }
          if (mode === IMAGE_DRAG_PAGE) {
            if (pagerRelease) pagerRelease(cleanEnd ? event.translationX : 0, cleanEnd ? event.velocityX : 0)
            return
          }
          if (mode === IMAGE_DRAG_DISMISS) {
            if (cleanEnd && (Math.abs(event.translationY) > 110 || Math.abs(event.velocityY) > 900)) {
              // The image carries on the way it was flung while the viewer fades.
              if (DRAG_DISMISS_FEEDBACK && !reduceMotion) translateY.value = withTiming(Math.sign(event.translationY || event.velocityY) * height, { duration: 220 })
              runOnJS(onDismiss)()
              return
            }
            translateY.value = reduceMotion ? 0 : withSpring(0, { damping: 18, stiffness: 220 })
            if (DRAG_DISMISS_FEEDBACK) dismissOffset.value = reduceMotion ? 0 : withSpring(0, { damping: 18, stiffness: 220 })
          }
        })
        .onFinalize(() => {
          const mode = dragMode.value
          dragMode.value = IMAGE_DRAG_UNDECIDED
          if (mode === IMAGE_DRAG_DISMISS && dismissOffset.value !== 0) {
            translateY.value = reduceMotion ? 0 : withSpring(0, { damping: 18, stiffness: 220 })
            if (DRAG_DISMISS_FEEDBACK) dismissOffset.value = reduceMotion ? 0 : withSpring(0, { damping: 18, stiffness: 220 })
          }
          if ((mode === IMAGE_DRAG_PAGE || pageOverflow.value !== 0) && pagerRelease) {
            pageOverflow.value = 0
            pagerRelease(0, 0)
          }
        })

      return Gesture.Simultaneous(twoFingerGestures, oneFingerPan, taps)
    }

    const zoomPan = Gesture.Pan()
      .enabled(iosZoomEnabled)
      .minDistance(5)
      // Two fingers move the image through twoFingerPan + pinch.
      .maxPointers(1)
      .onBegin(() => {
        savedX.value = translateX.value
        savedY.value = translateY.value
      })
      .onUpdate((event) => {
        if (twoFingers.value > 0) return
        const next = clampTransform(
          { scale: scale.value, x: savedX.value + event.translationX, y: savedY.value + event.translationY },
          { width, height },
          { width: fittedWidth.value, height: fittedHeight.value },
        )
        translateX.value = next.x
        translateY.value = next.y
      })
      .onEnd(() => {
        savedX.value = translateX.value
        savedY.value = translateY.value
      })

    const dismissPan = Gesture.Pan()
      .enabled(!iosZoomEnabled)
      .maxPointers(1)
      .activeOffsetY([-12, 12])
      .failOffsetX([-18, 18])
      .onUpdate((event) => {
        if (twoFingers.value > 0) return
        translateY.value = event.translationY
      })
      .onEnd((event, success) => {
        if (success && twoFingers.value === 0 && (Math.abs(event.translationY) > 110 || Math.abs(event.velocityY) > 900)) {
          runOnJS(onDismiss)()
          return
        }
        translateY.value = reduceMotion ? 0 : withSpring(0, { damping: 18, stiffness: 220 })
      })

    return Gesture.Simultaneous(twoFingerGestures, zoomPan, dismissPan, taps)
  }, [
    dismissOffset, dragMode, fittedHeight, fittedWidth, hasPager, height, iosZoomEnabled,
    multiTouchActive, onChromeToggle, onDismiss, pageOverflow, pagerDrag, pagerRelease,
    panOriginX, panOriginY, panX, panY, pinchFocus, pinchScale, pinchStart, pinching,
    reduceMotion, savedX, savedY, scale, translateX, translateY, twoFingerPanning,
    twoFingers, updateZoomMode, width,
  ])
  const pageActions = pager ? [
    ...(pager.previous ? [{ name: 'previous', label: 'Previous image' }] : []),
    ...(pager.next ? [{ name: 'next', label: 'Next image' }] : []),
  ] : undefined
  const thumbnailShown = Boolean(placeholder) && !error && !fullImageShown

  return (
    <GestureDetector gesture={gestures}>
      <View
        accessible
        accessibilityActions={pageActions}
        accessibilityHint={chromeVisible ? 'Hides the preview controls' : 'Shows the preview controls'}
        accessibilityLabel={`Fullscreen preview of ${item.name}`}
        accessibilityRole="image"
        onAccessibilityAction={pager ? (event) => {
          if (event.nativeEvent.actionName === 'next') pager.next?.()
          else if (event.nativeEvent.actionName === 'previous') pager.previous?.()
        } : undefined}
        // A screen reader's activation is the single tap that shows or hides the controls.
        onAccessibilityTap={onChromeToggle}
        style={{ width, height }}
      >
        {uri || thumbnailShown ? (
          <Reanimated.View style={[styles.imageCanvas, imageStyle]}>
            {thumbnailShown ? (
              <Image
                accessibilityIgnoresInvertColors
                onLoad={(event) => {
                  if (uri && !loading) return
                  syncFittedSize(event.nativeEvent.source)
                }}
                resizeMode="contain"
                source={{ uri: placeholder }}
                style={styles.thumbnailImage}
              />
            ) : null}
            {uri ? (
            <Reanimated.Image
              accessibilityIgnoresInvertColors
              onError={() => {
                setError('The full-resolution image could not be loaded.')
                setLoading(false)
                setUri('')
              }}
              onLoad={(event) => {
                syncFittedSize(event.nativeEvent.source)
                onResolved(item.id, uri)
                setLoading(false)
                // The sharper image fades in over the thumbnail, which then goes.
                if (!placeholder || reduceMotion) {
                  fullImageOpacity.value = 1
                  showFullImage()
                } else {
                  fullImageOpacity.value = withTiming(1, { duration: FULL_IMAGE_FADE_MS }, (finished) => {
                    if (finished) runOnJS(showFullImage)()
                  })
                }
              }}
              source={{ uri }}
              resizeMode="contain"
              style={[styles.fullImage, fullImageStyle]}
            />
            ) : null}
            {loading && !placeholder ? <View style={styles.imageLoadingOverlay}><ActivityIndicator color="#ffffff" size="large" /></View> : null}
          </Reanimated.View>
        ) : (
          <View style={styles.imageState}>
            {loading ? <ActivityIndicator color="#ffffff" size="large" /> : (
              <>
                <Text style={styles.imageErrorTitle}>Image unavailable</Text>
                <Text style={styles.imageErrorText}>{error}</Text>
                <AppPressable accessibilityRole="button" onPress={() => setRetryRevision((value) => value + 1)} style={styles.retryButton}>
                  <RefreshCw color="#ffffff" size={16} />
                  <Text style={styles.retryText}>Try Again</Text>
                </AppPressable>
              </>
            )}
          </View>
        )}
        {loading && thumbnailShown ? (
          <View pointerEvents="none" style={styles.cornerProgress}>
            <ActivityIndicator color="#ffffff" size="small" />
          </View>
        ) : null}
      </View>
    </GestureDetector>
  )
}

export function AttachmentImageViewer({
  initialIndex,
  items,
  onClose,
  onSave,
  onShare,
  origin,
  reduceMotion = false,
  reduceTransparency = false,
  resolveUri,
  saveLabel = 'Save',
  thumbnail,
  visible,
}: AttachmentImageViewerProps) {
  const { height, width } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [index, setIndex] = useState(initialIndex)
  const [chromeVisible, setChromeVisible] = useState(true)
  const [presentationReady, setPresentationReady] = useState(reduceMotion)
  const [zoomed, setZoomed] = useState(false)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [savedIds, setSavedIds] = useState<ReadonlySet<string>>(() => new Set())
  const listRef = useRef<FlatList<AttachmentImagePreviewItem>>(null)
  const closingRef = useRef(false)
  const resolvedUrisRef = useRef(new Map<string, string>())
  const chromeProgress = useSharedValue(1)
  const presentationProgress = useSharedValue(reduceMotion ? 1 : 0)
  const dismissOffset = useSharedValue(0)
  /** Android: 1 while the image grows from (or shrinks back to) the thumbnail it was opened from. */
  const fromOrigin = useSharedValue(1)
  /** Android: the pager's page, and its position (left edge of the first page), both on the UI thread. */
  const pageIndex = useSharedValue(index)
  const pagerOffset = useSharedValue(-index * width)
  const destinationFrame = useMemo(() => fittedFullscreenImageFrame(
    width,
    height,
    origin?.imageWidth ?? origin?.width ?? width,
    origin?.imageHeight ?? origin?.height ?? height,
  ), [height, origin?.height, origin?.imageHeight, origin?.imageWidth, origin?.width, width])

  const nativeFromFrame = useMemo(() => origin ? {
    x: origin.x,
    y: origin.y,
    width: origin.width,
    height: origin.height,
    cornerRadius: origin.cornerRadius,
  } : undefined, [origin])
  const nativeToFrame = useMemo(() => ({
    ...destinationFrame,
    cornerRadius: 0,
  }), [destinationFrame])
  const openingTransform = useMemo(
    () => ANDROID_GALLERY && origin ? originTransform(origin, { width, height }, destinationFrame) : null,
    [destinationFrame, height, origin, width],
  )

  useEffect(() => {
    if (!visible) return
    closingRef.current = false
    setPresentationReady(reduceMotion)
    setIndex(Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1)))
    setChromeVisible(true)
    setZoomed(false)
    setSavedIds(new Set())
    dismissOffset.value = 0
  }, [dismissOffset, initialIndex, items.length, reduceMotion, visible])

  useEffect(() => {
    if (!visible) return
    presentationProgress.value = reduceMotion ? 1 : 0
    if (reduceMotion) return
    if (ANDROID_GALLERY) {
      // Shown and usable from the first frame, growing out of the thumbnail.
      fromOrigin.value = 1
      presentationProgress.value = withTiming(1, { duration: ANDROID_OPEN_MS, easing: EMPHASIZED_DECELERATE })
      setPresentationReady(true)
      return
    }
    presentationProgress.value = withTiming(1, { duration: 420 })
    if (!supportsNativeImageTransition || !origin?.uri || !nativeFromFrame) {
      const readyTimer = setTimeout(() => setPresentationReady(true), 420)
      return () => clearTimeout(readyTimer)
    }
    let cancelled = false
    const frame = requestAnimationFrame(() => {
      void (async () => {
        const animated = await animateImageTransition(origin.uri!, nativeFromFrame, nativeToFrame, true)
        if (!animated) await new Promise((resolve) => setTimeout(resolve, 420))
        if (!cancelled) setPresentationReady(true)
      })()
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [fromOrigin, nativeFromFrame, nativeToFrame, origin?.uri, presentationProgress, reduceMotion, visible])

  // Android: the pager follows a page chosen in JS (opening, screen readers) and a new width; a
  // page turned by a gesture is already where it belongs.
  const pagerWidthRef = useRef(width)
  useEffect(() => {
    if (!ANDROID_GALLERY) return
    const resized = pagerWidthRef.current !== width
    pagerWidthRef.current = width
    if (pageIndex.value === index && !resized) return
    cancelAnimation(pagerOffset)
    pageIndex.value = index
    pagerOffset.value = -index * width
  }, [index, pageIndex, pagerOffset, width])

  // Opens on the chosen image. A later size change (rotation, unfolding, split screen) remounts the
  // list, which then starts at the image on screen, and its layout scrolls there too.
  const listKey = `${Math.round(width)}x${Math.round(height)}`
  const [listSize, setListSize] = useState<{ key: string; resized: boolean } | null>(null)
  if (!visible) {
    if (listSize) setListSize(null)
  } else if (!listSize) setListSize({ key: listKey, resized: false })
  else if (listSize.key !== listKey) setListSize({ key: listKey, resized: true })
  const listStartIndex = listSize?.resized ? index : initialIndex
  const widthRef = useRef(width)
  widthRef.current = width
  useEffect(() => {
    if (!visible) return
    const targetIndex = Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1))
    let secondFrame = 0
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        listRef.current?.scrollToOffset({ animated: false, offset: widthRef.current * targetIndex })
      })
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      if (secondFrame) cancelAnimationFrame(secondFrame)
    }
  }, [initialIndex, items.length, visible])

  useEffect(() => {
    const target = chromeVisible ? 1 : 0
    chromeProgress.value = reduceMotion ? target : withTiming(target, { duration: 180 })
  }, [chromeProgress, chromeVisible, reduceMotion])

  const current = items[index]
  const getItemLayout = useCallback((_: ArrayLike<AttachmentImagePreviewItem> | null | undefined, itemIndex: number) => ({
    index: itemIndex,
    length: width,
    offset: width * itemIndex,
  }), [width])
  const handleScrollEnd = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = Math.round(event.nativeEvent.contentOffset.x / Math.max(1, width))
    setIndex(Math.min(Math.max(0, next), Math.max(0, items.length - 1)))
  }, [items.length, width])
  const handleListLayout = useCallback((event: LayoutChangeEvent) => {
    listRef.current?.scrollToOffset({
      animated: false,
      offset: event.nativeEvent.layout.width * index,
    })
  }, [index])
  const requestClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    setChromeVisible(false)
    if (reduceMotion) {
      onClose()
      return
    }
    if (ANDROID_GALLERY) {
      // Back into the thumbnail when it is the image opened and nothing moved it; otherwise it fades.
      fromOrigin.value = current?.id === origin?.itemId && !zoomed && dismissOffset.value === 0 ? 1 : 0
      presentationProgress.value = withTiming(0, { duration: ANDROID_CLOSE_MS, easing: EMPHASIZED_ACCELERATE })
      setTimeout(onClose, ANDROID_CLOSE_MS)
      return
    }
    presentationProgress.value = withTiming(0, { duration: 420 })
    const transitionUri = current?.id === origin?.itemId
      ? resolvedUrisRef.current.get(current.id) ?? origin.uri
      : undefined
    if (supportsNativeImageTransition && transitionUri && nativeFromFrame) {
      void (async () => {
        const animated = await animateImageTransition(transitionUri, nativeFromFrame, nativeToFrame, false)
        if (!animated) await new Promise((resolve) => setTimeout(resolve, 420))
        onClose()
      })()
      return
    }
    setTimeout(onClose, 420)
  }, [current?.id, dismissOffset, fromOrigin, nativeFromFrame, nativeToFrame, onClose, origin?.itemId, origin?.uri, presentationProgress, reduceMotion, zoomed])
  const save = useCallback((item: AttachmentImagePreviewItem) => {
    if (!onSave || savingId) return
    setSavingId(item.id)
    void onSave(item).then((saved) => {
      if (saved) setSavedIds((ids) => new Set(ids).add(item.id))
    }).finally(() => setSavingId(null))
  }, [onSave, savingId])
  const itemCount = items.length
  const dragPage = useCallback((dx: number) => {
    'worklet'
    cancelAnimation(pagerOffset)
    pagerOffset.value = pagerDragOffset(pageIndex.value, itemCount, width, dx)
  }, [itemCount, pageIndex, pagerOffset, width])
  const releasePage = useCallback((dx: number, velocity: number) => {
    'worklet'
    const next = settledPage(pageIndex.value, itemCount, width, dx, velocity)
    const turned = next !== pageIndex.value
    pageIndex.value = next
    pagerOffset.value = withTiming(-next * width, { duration: 250, easing: EMPHASIZED_DECELERATE })
    if (turned) runOnJS(setIndex)(next)
  }, [itemCount, pageIndex, pagerOffset, width])
  const toggleChrome = useCallback(() => {
    setChromeVisible((value) => !value)
  }, [])
  const markResolved = useCallback((itemId: string, resolvedUri: string) => {
    resolvedUrisRef.current.set(itemId, resolvedUri)
  }, [])
  const renderPage = (item: AttachmentImagePreviewItem, page: number) => (
    <View key={item.id} style={[styles.page, { left: page * width, width, height }]}>
      <ZoomableImage
        chromeVisible={chromeVisible}
        dismissOffset={dismissOffset}
        height={height}
        item={item}
        onChromeToggle={toggleChrome}
        onDismiss={requestClose}
        onResolved={markResolved}
        onZoomChange={setZoomed}
        pager={{
          active: page === index,
          drag: dragPage,
          release: releasePage,
          next: page < itemCount - 1 ? () => setIndex(page + 1) : undefined,
          previous: page > 0 ? () => setIndex(page - 1) : undefined,
        }}
        reduceMotion={reduceMotion}
        resolveUri={resolveUri}
        thumbnail={thumbnail}
        thumbnailUri={item.id === origin?.itemId ? origin.uri : undefined}
        width={width}
      />
    </View>
  )
  const pagerStyle = useAnimatedStyle(() => ({ transform: [{ translateX: pagerOffset.value }] }))
  const renderItem = useCallback(({ item }: { item: AttachmentImagePreviewItem }) => (
    <ZoomableImage
      chromeVisible={chromeVisible}
      dismissOffset={dismissOffset}
      height={height}
      item={item}
      onChromeToggle={toggleChrome}
      onDismiss={requestClose}
      onResolved={markResolved}
      onZoomChange={setZoomed}
      reduceMotion={reduceMotion}
      resolveUri={resolveUri}
      width={width}
    />
  ), [chromeVisible, dismissOffset, height, markResolved, reduceMotion, requestClose, resolveUri, toggleChrome, width])
  const chromeStyle = useAnimatedStyle(() => ({
    opacity: chromeProgress.value
      * interpolate(presentationProgress.value, [0, 0.72, 1], [0, 0, 1])
      * interpolate(Math.abs(dismissOffset.value), [0, 80], [1, 0], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(chromeProgress.value, [0, 1], [-8, 0]) }],
  }))
  // Dragging the image away shows more and more of the chat behind it.
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: presentationProgress.value * interpolate(Math.abs(dismissOffset.value), [0, height / 2], [1, 0.2], Extrapolation.CLAMP),
  }))
  const galleryStyle = useAnimatedStyle(() => {
    if (!ANDROID_GALLERY) {
      return {
        opacity: interpolate(presentationProgress.value, [0, 0.76, 1], [0, 0, 1]),
        transform: [{ scale: interpolate(presentationProgress.value, [0, 1], [0.985, 1]) }],
      }
    }
    const progress = presentationProgress.value
    const growing = openingTransform && fromOrigin.value === 1 ? openingTransform : null
    return {
      opacity: interpolate(progress, [0, 0.2, 1], [0, 1, 1], Extrapolation.CLAMP),
      transform: [
        { translateX: growing ? growing.x * (1 - progress) : 0 },
        { translateY: growing ? growing.y * (1 - progress) : 0 },
        { scale: interpolate(progress, [0, 1], [growing ? growing.scale : 0.92, 1]) },
      ],
    }
  })
  const chromeTop = Math.max(insets.top, 16)

  if (!items.length) return null
  return (
    <Modal
      animationType="none"
      onRequestClose={requestClose}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      supportedOrientations={Platform.OS === 'ios' && Platform.isPad
        ? ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']
        : ['portrait']}
      transparent
      visible={visible}
    >
      {/* A modal is a window of its own on Android, and gestures there need their own root. */}
      <GestureHandlerRootView style={styles.root}>
        <View accessibilityViewIsModal onAccessibilityEscape={requestClose} style={styles.root}>
          <StatusBar hidden style="light" />
          <Reanimated.View pointerEvents="none" style={[styles.backdrop, backdropStyle]} />
          <Reanimated.View pointerEvents={presentationReady ? 'auto' : 'none'} style={[styles.gallery, galleryStyle]}>
            {ANDROID_GALLERY ? (
              <Reanimated.View style={[styles.pager, { width: width * itemCount, height }, pagerStyle]}>
                {mountedPages(index, itemCount).map((page) => renderPage(items[page]!, page))}
              </Reanimated.View>
            ) : (
            <FlatList
              key={listKey}
              data={items}
              decelerationRate="fast"
              getItemLayout={getItemLayout}
              horizontal
              initialNumToRender={3}
              maxToRenderPerBatch={3}
              initialScrollIndex={Math.min(listStartIndex, Math.max(0, items.length - 1))}
              keyExtractor={(item) => item.id}
              onLayout={handleListLayout}
              onMomentumScrollEnd={handleScrollEnd}
              pagingEnabled
              renderItem={renderItem}
              scrollEnabled={!zoomed}
              showsHorizontalScrollIndicator={false}
              windowSize={3}
              ref={listRef}
            />
            )}
          </Reanimated.View>
          <Reanimated.View
            // Faded-out controls cannot be used, so screen readers skip them too.
            accessibilityElementsHidden={!chromeVisible}
            importantForAccessibility={chromeVisible ? 'auto' : 'no-hide-descendants'}
            pointerEvents={presentationReady && chromeVisible ? 'box-none' : 'none'}
            style={[styles.chrome, { paddingTop: Platform.OS === 'android' ? 0 : chromeTop }, chromeStyle]}
          >
            {Platform.OS === 'android' ? (
              <View style={[styles.appBar, { paddingTop: insets.top, paddingLeft: 4 + insets.left, paddingRight: 4 + insets.right }]}>
                <MaterialIconButton color="#ffffff" icon="arrow.left" label="Close image preview" onPress={requestClose} />
                <View style={styles.appBarTitle}>
                  <Text accessibilityRole="header" numberOfLines={1} style={styles.appBarName}>{current?.name ?? 'Image'}</Text>
                  {items.length > 1 ? <Text style={styles.count}>{`${index + 1} of ${items.length}`}</Text> : null}
                </View>
                {onSave && current ? (
                  <MaterialIconButton
                    color="#ffffff"
                    disabled={savingId !== null || savedIds.has(current.id)}
                    icon={savedIds.has(current.id) ? 'checkmark' : 'square.and.arrow.down'}
                    label={savedIds.has(current.id) ? 'Saved' : saveLabel}
                    onPress={() => save(current)}
                  />
                ) : null}
                <MaterialIconButton color="#ffffff" icon="square.and.arrow.up" label={`Share ${current?.name ?? 'image'}`} onPress={() => current && onShare(current)} />
              </View>
            ) : (
              // Side insets keep the buttons out of the iPhone Duo's vertical bar.
              <View style={[styles.topBar, { paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]}>
                <GlassIconButton colorScheme="dark" icon="xmark" label="Close image preview" onPress={requestClose} />
                <GalleryMetadata
                  count={items.length > 1 ? `${index + 1} of ${items.length}` : undefined}
                  name={current?.name ?? 'Image'}
                  onPress={() => setChromeVisible(false)}
                  reduceTransparency={reduceTransparency}
                />
                <GlassIconButton
                  colorScheme="dark"
                  icon="square.and.arrow.up"
                  label={`Share ${current?.name ?? 'image'}`}
                  onPress={() => current && onShare(current)}
                />
              </View>
            )}
          </Reanimated.View>
        </View>
      </GestureHandlerRootView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: '#000000' },
  gallery: { flex: 1 },
  imageCanvas: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  fullImage: { width: '100%', height: '100%' },
  thumbnailImage: { ...StyleSheet.absoluteFill },
  cornerProgress: { position: 'absolute', right: 20, bottom: 32 },
  pager: { flexDirection: 'row' },
  page: { position: 'absolute', top: 0 },
  imageState: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 10 },
  imageLoadingOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: '#000000' },
  imageErrorTitle: { color: '#ffffff', fontSize: 17, fontWeight: '700' },
  imageErrorText: { color: 'rgba(255,255,255,0.62)', fontSize: 13, lineHeight: 18, textAlign: 'center' },
  retryButton: { minHeight: 44, marginTop: 8, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 22, paddingHorizontal: 18, backgroundColor: 'rgba(255,255,255,0.16)' },
  retryText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  chrome: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'flex-start' },
  appBar: { minHeight: 64, flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.45)' },
  appBarTitle: { minWidth: 0, flex: 1, paddingHorizontal: 4 },
  appBarName: { color: '#ffffff', fontSize: 16, fontWeight: '500', lineHeight: 24, letterSpacing: 0.15 },
  topBar: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 16 },
  metadataSlot: { minWidth: 0, flex: 1, alignItems: 'center', justifyContent: 'center' },
  metadataNativeHost: { minHeight: 44, justifyContent: 'center' },
  metadataGlass: { minWidth: 0, maxWidth: 520, minHeight: 44, flex: 1, borderRadius: 22, overflow: 'hidden' },
  metadataFallback: { backgroundColor: 'rgba(44,44,46,0.86)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.16)' },
  metadataPressed: { opacity: 0.72, transform: [{ scale: 0.985 }] },
  titleBlock: { minWidth: 0, minHeight: 44, flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 5 },
  title: { maxWidth: '100%', color: '#ffffff', fontSize: 14, fontWeight: '600' },
  count: { marginTop: 2, color: 'rgba(255,255,255,0.62)', fontSize: 11, fontVariant: ['tabular-nums'] },
})
