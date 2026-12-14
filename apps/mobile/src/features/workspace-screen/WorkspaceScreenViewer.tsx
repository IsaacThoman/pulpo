import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
} from 'react-native'
import { AppPressable } from '../../platform/AppPressable'
import * as Clipboard from 'expo-clipboard'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { StatusBar } from 'expo-status-bar'
import { Haptics } from '../../platform/haptics'
import { Eye, EyeOff, SendHorizontal } from 'lucide-react-native'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Reanimated, { cancelAnimation, runOnJS, useAnimatedReaction, useAnimatedStyle, useSharedValue, withDecay, withDelay, withTiming } from 'react-native-reanimated'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import type { WorkspaceScreenInputEventInput } from '@pulpo/contracts'
import { useAccessibilityAnnouncement } from '../../platform/accessibilityAnnouncement'
import { MaterialIconButton } from '../../platform/MaterialUI'
import { useAppTheme, type AppTheme } from '../../theme'
import { fetchWorkspaceScreenStatus, isControlRefusedError, isNotControlledError, postWorkspaceScreenControl, postWorkspaceScreenInput } from './api'
import { ControlSession } from './control'
import { clearFrames } from './frameFiles'
import { FramePicture } from './FramePicture'
import {
  clampTransform,
  DOUBLE_TAP_ZOOM,
  fittedSize,
  keyboardTransform,
  pinchTransform,
  screenPoint,
  scrollNotches,
  sideRailSuits,
  sideRailWidth,
  type Point,
  type Size,
  type ViewTransform,
} from './geometry'
import { InputQueue, textEvents } from './inputQueue'
import { onNetworkReturn } from './network'
import { useWorkspaceScreenViewer } from './store'

export const WORKSPACE_SCREEN_TITLE = 'Workspace screen'
export const WORKSPACE_SCREEN_NONE_TEXT = "No workspace is running for this chat. The screen is there while the agent's workspace is, and goes when the workspace shuts down after sitting idle."
export const WORKSPACE_SCREEN_UNAVAILABLE_TEXT = 'This workspace has no screen.'
const CONTROL_LOST_TEXT = "Control ended, so you're watching again."
const CONTROL_REFUSED_TEXT = "Couldn't take control. Try again."
const CONTROL_AWAY_TEXT = 'Control was handed back while you were away.'
const BACK_RELEASED_TEXT = 'Control handed back. Press Back again to close.'
const INPUT_FAILED_TEXT = "Couldn't send that to the workspace."
const CLIPBOARD_EMPTY_TEXT = 'There is no text to paste.'
const CLOSE_LABEL = 'Close workspace screen'
const SCREEN_ACTIONS_HINT = 'Acts where you last clicked, or in the middle of the screen. The keys and the text field that follow move around the screen and type on it.'

const ANDROID = Platform.OS === 'android'
const KEEP_AWAKE_TAG = 'workspace-screen'
/**
 * With no new picture and nothing done on the screen for this long, the phone may dim and lock
 * again, in control or not: a phone left lying must not keep the agent off the screen for good.
 */
const KEEP_AWAKE_IDLE_MS = 5 * 60_000
/** Back from another app within this long (copying a code, a password), control is taken up again. */
const BACKGROUND_GRACE_MS = 60_000
/** A request that takes longer than this shows as sending. */
const SENDING_DELAY_MS = 300
/** The slowest lift of the finger, in points a second, that keeps the page scrolling. */
const FLING_MIN_VELOCITY = 400
const FLING_DECELERATION = 0.996
const TOUCH_RING_SIZE = 56
const TOUCH_RING_MS = 380
const POINTER_SIZE = 16
/** How long the mark at a click stays: about as long as the picture with the pointer there takes to come. */
const POINTER_HOLD_MS = 1_500
const ACCESSIBILITY_SCROLL_NOTCHES = 3

/** What a screen reader can do on the picture while in control, at the last point clicked. */
const SCREEN_ACTIONS = [
  { name: 'activate', label: 'Click' },
  { name: 'longpress', label: 'Right-click' },
  { name: 'scrollUp', label: 'Scroll up' },
  { name: 'scrollDown', label: 'Scroll down' },
]

/** The keys a phone keyboard has no way to send, in the app tools' words. */
const KEYS: Array<{ keys: string; label: string; accessibilityLabel: string }> = [
  { keys: 'enter', label: 'Enter', accessibilityLabel: 'Enter' },
  { keys: 'backspace', label: 'Backspace', accessibilityLabel: 'Backspace' },
  { keys: 'tab', label: 'Tab', accessibilityLabel: 'Tab' },
  { keys: 'escape', label: 'Esc', accessibilityLabel: 'Escape' },
  { keys: 'left', label: '←', accessibilityLabel: 'Left arrow' },
  { keys: 'up', label: '↑', accessibilityLabel: 'Up arrow' },
  { keys: 'down', label: '↓', accessibilityLabel: 'Down arrow' },
  { keys: 'right', label: '→', accessibilityLabel: 'Right arrow' },
]

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'none' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; screen: Size }

/** Asked when the system's Back wants to close the viewer; answers true when it did something else instead. */
type BackRequest = RefObject<(() => boolean) | null>

/**
 * The live picture of a chat's workspace screen. The owner watches what the agent does on it and
 * can take it over, to sign in to a site for example, then hand it back.
 */
export function WorkspaceScreenViewer({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  const theme = useAppTheme()
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setPhase({ kind: 'loading' })
    void fetchWorkspaceScreenStatus(chatId, controller.signal).then((status) => {
      if (controller.signal.aborted) return
      if (status.state === 'ready') setPhase({ kind: 'ready', screen: { width: status.width, height: status.height } })
      else setPhase({ kind: status.state })
    }).catch((error) => {
      if (controller.signal.aborted) return
      setPhase({ kind: 'error', message: error instanceof Error && error.message ? error.message : "Couldn't open the screen." })
    })
    return () => controller.abort()
  }, [attempt, chatId])

  useEffect(() => () => clearFrames(), [])

  const onGone = useCallback(() => setPhase({ kind: 'none' }), [])

  // On Android the picture gets the room when the phone is on its side or the keyboard is up: the
  // bar goes, and the screen's own controls carry the way out.
  const dimensions = useWindowDimensions()
  const landscape = ANDROID && phase.kind === 'ready' && sideRailSuits(dimensions, phase.screen)
  const typing = useKeyboardOpen()
  const live = phase.kind === 'ready'
  const backHandler = useRef<(() => boolean) | null>(null)
  const requestClose = useCallback(() => {
    if (ANDROID && backHandler.current?.()) return
    onClose()
  }, [onClose])

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={requestClose}
      supportedOrientations={Platform.OS === 'ios' && Platform.isPad
        ? ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']
        : ['portrait']}
    >
      <GestureHandlerRootView style={styles.flex}>
        <SafeAreaView onAccessibilityEscape={onClose} edges={['top', 'bottom', 'left', 'right']} style={[styles.flex, { backgroundColor: theme.background }]}>
          {landscape ? <StatusBar hidden style={theme.isDark ? 'light' : 'dark'} /> : null}
          {live && (landscape || typing) ? null : ANDROID ? (
            <View style={styles.appBar}>
              <MaterialIconButton icon="arrow.left" label={CLOSE_LABEL} onPress={onClose} />
              <Text accessibilityRole="header" numberOfLines={1} style={[styles.appBarTitle, { color: theme.text }]}>{WORKSPACE_SCREEN_TITLE}</Text>
            </View>
          ) : (
            <View style={[styles.header, { borderBottomColor: theme.separator }]}>
              <View style={styles.headerSide} />
              <Text accessibilityRole="header" numberOfLines={1} style={[styles.headerTitle, { color: theme.text }]}>{WORKSPACE_SCREEN_TITLE}</Text>
              <AppPressable accessibilityRole="button" hitSlop={10} onPress={onClose} style={[styles.headerSide, styles.headerTrailing]}>
                <Text style={[styles.headerButton, { color: theme.blue }]}>Done</Text>
              </AppPressable>
            </View>
          )}
          {phase.kind === 'ready' ? (
            <LiveScreen backHandler={backHandler} chatId={chatId} landscape={landscape} onClose={onClose} onGone={onGone} screen={phase.screen} theme={theme} typing={typing} />
          ) : (
            <View style={styles.message}>
              {phase.kind === 'loading' ? <ActivityIndicator accessibilityLabel="Loading the screen" color={theme.secondary} /> : null}
              {phase.kind === 'none' ? <Text style={[styles.messageText, { color: theme.secondary }]}>{WORKSPACE_SCREEN_NONE_TEXT}</Text> : null}
              {phase.kind === 'unavailable' ? <Text style={[styles.messageText, { color: theme.secondary }]}>{WORKSPACE_SCREEN_UNAVAILABLE_TEXT}</Text> : null}
              {phase.kind === 'error' ? (
                <>
                  <Text style={[styles.messageText, { color: theme.secondary }]}>{phase.message}</Text>
                  <AppPressable accessibilityRole="button" onPress={() => setAttempt((value) => value + 1)} style={({ pressed }) => [styles.button, styles.retryButton, { backgroundColor: theme.fillStrong }, pressed && styles.pressed]}>
                    <Text style={[styles.buttonText, { color: theme.text }]}>Try again</Text>
                  </AppPressable>
                </>
              ) : null}
            </View>
          )}
        </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  )
}

/** Shows the viewer for the chat it was opened for, while the chat screen is there. */
export function WorkspaceScreenHost() {
  const chatId = useWorkspaceScreenViewer((state) => state.chatId)
  const close = useWorkspaceScreenViewer((state) => state.close)
  useEffect(() => close, [close])
  return chatId ? <WorkspaceScreenViewer chatId={chatId} onClose={close} /> : null
}

function useForeground(): boolean {
  // `inactive` is iOS covering the app for a moment (Control Center, a call banner); only leaving it pauses.
  const [foreground, setForeground] = useState(AppState.currentState !== 'background')
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setForeground(state !== 'background'))
    return () => subscription.remove()
  }, [])
  return foreground
}

/** Whether the keyboard is up, on Android, where the viewer rearranges itself around it. */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!ANDROID) return
    const show = Keyboard.addListener('keyboardDidShow', () => setOpen(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => setOpen(false))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  return open
}

/**
 * Keeps the phone from dimming and locking while there is something to watch: a lock would stop
 * the picture and hand control back. Android only.
 */
function useScreenAwake(awake: boolean): void {
  useEffect(() => {
    if (!ANDROID || !awake) return
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined)
    return () => { void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined) }
  }, [awake])
}

/** The controls under the picture, or beside it on an Android phone held sideways. */
function ControlsFrame({ railWidth, theme, children }: { railWidth: number | null; theme: AppTheme; children: ReactNode }) {
  if (!ANDROID) return <View style={[styles.controls, { borderTopColor: theme.separator }]}>{children}</View>
  // Scrolls when a large font, a split window or the keyboard leaves it less room than it needs.
  return (
    <ScrollView
      contentContainerStyle={[styles.controlsContent, railWidth !== null && styles.railContent]}
      keyboardShouldPersistTaps="always"
      showsVerticalScrollIndicator={false}
      style={railWidth !== null
        ? [styles.rail, { width: railWidth, borderStartColor: theme.separator }]
        : [styles.controlsScroll, { borderTopColor: theme.separator }]}
    >
      {children}
    </ScrollView>
  )
}

function LiveScreen({ chatId, screen, onGone, onClose, backHandler, landscape, typing, theme }: {
  chatId: string
  screen: Size
  onGone: () => void
  onClose: () => void
  backHandler: BackRequest
  /** Android only: the window is wide enough for the controls to sit beside the picture. */
  landscape: boolean
  /** Android only: the keyboard is up, so only what typing needs stays on screen. */
  typing: boolean
  theme: AppTheme
}) {
  const foreground = useForeground()
  const [connected, setConnected] = useState(true)
  const [held, setHeld] = useState(false)
  const [taking, setTaking] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [hideText, setHideText] = useState(false)
  const [hasPicture, setHasPicture] = useState(false)
  // Android only: input is taking a while to reach the workspace, the hint has done its job, and
  // nothing has happened for long enough to let the phone sleep.
  const [sending, setSending] = useState(false)
  const [practised, setPractised] = useState(false)
  const [idle, setIdle] = useState(false)

  const sendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const session = useRef<{ control: ControlSession; input: InputQueue } | null>(null)
  if (!session.current) {
    const control = new ControlSession({
      post: (value) => postWorkspaceScreenControl(chatId, value),
      isRefusal: isControlRefusedError,
      onChange: (value, loss) => {
        setHeld(value)
        if (value) return
        // What was typed stays: control often ends by accident, and comes back with a tap.
        session.current?.input.clear()
        if (loss) setNotice(CONTROL_LOST_TEXT)
      },
    })
    const input = new InputQueue({
      send: (events) => postWorkspaceScreenInput(chatId, events),
      onError: (error) => {
        if (isNotControlledError(error)) control.lose()
        else setNotice(INPUT_FAILED_TEXT)
      },
      onBusy: ANDROID ? (busy) => {
        if (sendingTimer.current) clearTimeout(sendingTimer.current)
        sendingTimer.current = busy ? setTimeout(() => setSending(true), SENDING_DELAY_MS) : null
        if (!busy) setSending(false)
      } : undefined,
    })
    session.current = { control, input }
  }
  const { control, input } = session.current

  useEffect(() => () => {
    control.release()
    input.clear()
    if (sendingTimer.current) clearTimeout(sendingTimer.current)
  }, [control, input])

  // Leaving the app ends control on iOS. On Android, where signing in often means a trip to a
  // password manager or the messages, renewals only pause: the server lets control lapse by itself,
  // and coming back soon takes it up again.
  const awaySince = useRef<number | null>(null)
  useEffect(() => {
    if (!foreground) {
      if (!ANDROID) {
        control.release()
        return
      }
      awaySince.current = Date.now()
      control.pause()
      return
    }
    const since = awaySince.current
    awaySince.current = null
    if (since === null) return
    if (control.isHeld && Date.now() - since > BACKGROUND_GRACE_MS) {
      // The server let it lapse long ago. Giving it back now could take it from another viewer.
      control.lose()
      setNotice(CONTROL_AWAY_TEXT)
    } else control.renewNow()
  }, [control, foreground])
  useEffect(() => onNetworkReturn(() => {
    if (awaySince.current === null) control.renewNow()
  }), [control])

  // The system's Back first hands control back, so a swipe from the edge that was meant for the
  // workspace's screen does not close the viewer in one go.
  useEffect(() => {
    backHandler.current = () => {
      if (!control.isHeld) return false
      control.release()
      setNotice(BACK_RELEASED_TEXT)
      return true
    }
    return () => { backHandler.current = null }
  }, [backHandler, control])

  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noteActivity = useCallback(() => {
    if (!ANDROID) return
    if (idleTimer.current) clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => setIdle(true), KEEP_AWAKE_IDLE_MS)
    setIdle(false)
  }, [])
  // Opening the viewer, coming back to it and taking control count as doing something.
  useEffect(() => {
    noteActivity()
    return () => { if (idleTimer.current) clearTimeout(idleTimer.current) }
  }, [foreground, held, noteActivity])
  useScreenAwake(foreground && !idle)

  const onPicture = useCallback(() => {
    setHasPicture(true)
    noteActivity()
  }, [noteActivity])

  useAccessibilityAnnouncement(ANDROID && !connected ? 'Reconnecting' : null)

  // The view: the picture fitted into the viewport, then zoomed and moved by the user.
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 })
  const viewportWidth = useSharedValue(0)
  const viewportHeight = useSharedValue(0)
  const scale = useSharedValue(1)
  const offsetX = useSharedValue(0)
  const offsetY = useSharedValue(0)
  /** The last point clicked on the workspace's screen, in its pixels. */
  const lastPoint = useRef<Point | null>(null)
  const laidOut = useRef<Size>({ width: 0, height: 0 })
  /** The view and the viewport from before the keyboard came up, while it is up. */
  const beforeKeyboard = useRef<{ transform: ViewTransform; viewport: Size } | null>(null)
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    // Covered entirely for a moment (a tall keyboard on a small phone): the last real size stands.
    if (width <= 0 || height <= 0) return
    const size = { width, height }
    const previous = laidOut.current
    laidOut.current = size
    setViewport(size)
    viewportWidth.value = width
    viewportHeight.value = height
    const current = { scale: scale.value, x: offsetX.value, y: offsetY.value }
    const fitted = fittedSize(size, screen)
    // A turn of the phone starts over; `typing` is only ever true on Android.
    if (beforeKeyboard.current && beforeKeyboard.current.viewport.width !== width) beforeKeyboard.current = null
    let next: ViewTransform
    if (typing) {
      if (!beforeKeyboard.current && previous.width === width && height < previous.height) beforeKeyboard.current = { transform: current, viewport: previous }
      const base = beforeKeyboard.current
      next = base ? keyboardTransform(base.transform, base.viewport, size, screen, lastPoint.current) : clampTransform(current, size, fitted)
    } else {
      next = clampTransform(beforeKeyboard.current?.transform ?? current, size, fitted)
      beforeKeyboard.current = null
    }
    scale.value = next.scale
    offsetX.value = next.x
    offsetY.value = next.y
  }, [offsetX, offsetY, scale, screen, typing, viewportHeight, viewportWidth])
  const fitted = fittedSize(viewport, screen)
  const pictureStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offsetX.value }, { translateY: offsetY.value }, { scale: scale.value }],
  }))

  // A touch shows at once, before the workspace's answer comes back in a picture: a ring spreads
  // from the finger, and a mark holds the place until the picture shows the pointer there. Android only.
  const touchX = useSharedValue(0)
  const touchY = useSharedValue(0)
  const touchProgress = useSharedValue(1)
  const pointerX = useSharedValue(0)
  const pointerY = useSharedValue(0)
  const pointerOpacity = useSharedValue(0)
  const touchStyle = useAnimatedStyle(() => ({
    opacity: touchProgress.value >= 1 ? 0 : 0.45 * (1 - touchProgress.value),
    transform: [
      { translateX: touchX.value - TOUCH_RING_SIZE / 2 },
      { translateY: touchY.value - TOUCH_RING_SIZE / 2 },
      { scale: 0.3 + 0.7 * touchProgress.value },
    ],
  }))
  const pointerStyle = useAnimatedStyle(() => {
    const size = fittedSize({ width: viewportWidth.value, height: viewportHeight.value }, screen)
    return {
      opacity: pointerOpacity.value,
      transform: [
        { translateX: pointerX.value * size.width / Math.max(1, screen.width) - POINTER_SIZE / 2 },
        { translateY: pointerY.value * size.height / Math.max(1, screen.height) - POINTER_SIZE / 2 },
        // The mark keeps its size while the picture under it is zoomed.
        { scale: 1 / Math.max(1, scale.value) },
      ],
    }
  })

  const pointAt = useCallback((x: number, y: number) => screenPoint(
    { x, y },
    { scale: scale.value, x: offsetX.value, y: offsetY.value },
    { width: viewportWidth.value, height: viewportHeight.value },
    screen,
  ), [offsetX, offsetY, scale, screen, viewportHeight, viewportWidth])
  const send = useCallback((event: WorkspaceScreenInputEventInput) => {
    if (!control.isHeld) return
    setNotice(null)
    if (ANDROID) {
      setPractised(true)
      noteActivity()
    }
    input.push(event)
  }, [control, input, noteActivity])
  const clickScreen = useCallback((point: Point, button: 'left' | 'right') => {
    lastPoint.current = point
    if (button === 'right') void Haptics.selectionAsync(Haptics.AndroidHaptics.Context_Click)
    send({ type: 'click', x: point.x, y: point.y, button, count: 1 })
  }, [send])
  const clickAt = useCallback((x: number, y: number, button: 'left' | 'right') => {
    const point = pointAt(x, y)
    if (point) clickScreen(point, button)
  }, [clickScreen, pointAt])
  const scrollAt = useCallback((x: number, y: number, dx: number, dy: number) => {
    const point = pointAt(x, y)
    if (point) send({ type: 'scroll', x: point.x, y: point.y, dx, dy })
  }, [pointAt, send])
  const onScreenAction = useCallback((event: AccessibilityActionEvent) => {
    const point = lastPoint.current ?? { x: Math.round(screen.width / 2), y: Math.round(screen.height / 2) }
    const action = event.nativeEvent.actionName
    if (action === 'activate') clickScreen(point, 'left')
    else if (action === 'longpress') clickScreen(point, 'right')
    else if (action === 'scrollUp') send({ type: 'scroll', x: point.x, y: point.y, dx: 0, dy: -ACCESSIBILITY_SCROLL_NOTCHES })
    else if (action === 'scrollDown') send({ type: 'scroll', x: point.x, y: point.y, dx: 0, dy: ACCESSIBILITY_SCROLL_NOTCHES })
  }, [clickScreen, screen, send])

  const twoFingers = useSharedValue(0)
  const startScale = useSharedValue(1)
  const startX = useSharedValue(0)
  const startY = useSharedValue(0)
  const focalX = useSharedValue(0)
  const focalY = useSharedValue(0)
  const pinchScale = useSharedValue(1)
  const panX = useSharedValue(0)
  const panY = useSharedValue(0)
  const pinching = useSharedValue(false)
  const twoFingerPanning = useSharedValue(false)
  const dragStartX = useSharedValue(0)
  const dragStartY = useSharedValue(0)
  const sentNotches = useSharedValue(0)
  const dragAxis = useSharedValue(0)
  // After a quick drag the page keeps scrolling and slows down, as it does under a finger on a
  // phone: the drag's distance goes on growing by itself, and sends notches as the drag did.
  const flingDistance = useSharedValue(0)
  const flinging = useSharedValue(false)
  const haltedFling = useSharedValue(false)
  useAnimatedReaction(() => flingDistance.value, (distance) => {
    if (!flinging.value) return
    const vertical = dragAxis.value === 2
    const notches = scrollNotches(
      distance,
      sentNotches.value,
      { scale: scale.value, x: offsetX.value, y: offsetY.value },
      { width: viewportWidth.value, height: viewportHeight.value },
      screen,
    )
    if (notches === 0) return
    sentNotches.value += notches
    runOnJS(scrollAt)(dragStartX.value, dragStartY.value, vertical ? 0 : notches, vertical ? notches : 0)
  }, [screen, scrollAt])
  useEffect(() => {
    if (held) return
    cancelAnimation(flingDistance)
    flinging.value = false
  }, [flingDistance, flinging, held])

  // The gestures are built once per mode, not for every render: a detector that gets new ones has
  // to attach them again, which a gesture in progress would feel.
  const gesture = useMemo(() => {
    // Two fingers move the view: they pinch to zoom, and the picture follows their middle.
    const beginTwoFingers = (x: number, y: number) => {
      'worklet'
      if (twoFingers.value === 0) {
        startScale.value = scale.value
        startX.value = offsetX.value
        startY.value = offsetY.value
        focalX.value = x
        focalY.value = y
        pinchScale.value = 1
        panX.value = 0
        panY.value = 0
      }
      twoFingers.value += 1
    }
    const applyTwoFingers = () => {
      'worklet'
      const viewportSize = { width: viewportWidth.value, height: viewportHeight.value }
      const next = pinchTransform(
        { scale: startScale.value, x: startX.value, y: startY.value },
        { x: focalX.value, y: focalY.value },
        { x: focalX.value + panX.value, y: focalY.value + panY.value },
        pinchScale.value,
        viewportSize,
        fittedSize(viewportSize, screen),
      )
      scale.value = next.scale
      offsetX.value = next.x
      offsetY.value = next.y
    }
    const endTwoFingers = () => {
      'worklet'
      twoFingers.value = Math.max(0, twoFingers.value - 1)
    }
    const showTouch = (x: number, y: number) => {
      'worklet'
      if (!ANDROID) return
      const point = screenPoint(
        { x, y },
        { scale: scale.value, x: offsetX.value, y: offsetY.value },
        { width: viewportWidth.value, height: viewportHeight.value },
        screen,
      )
      if (!point) return
      touchX.value = x
      touchY.value = y
      touchProgress.value = 0
      touchProgress.value = withTiming(1, { duration: TOUCH_RING_MS })
      pointerX.value = point.x
      pointerY.value = point.y
      pointerOpacity.value = 1
      pointerOpacity.value = withDelay(POINTER_HOLD_MS, withTiming(0, { duration: 300 }))
    }
    const pinch = Gesture.Pinch()
      .onStart((event) => {
        pinching.value = true
        beginTwoFingers(event.focalX, event.focalY)
      })
      .onUpdate((event) => {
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
        beginTwoFingers(event.x, event.y)
      })
      .onUpdate((event) => {
        panX.value = event.translationX
        panY.value = event.translationY
        applyTwoFingers()
      })
      .onFinalize(() => {
        if (!twoFingerPanning.value) return
        twoFingerPanning.value = false
        endTwoFingers()
      })

    // One finger: while watching it moves the zoomed picture; while in control it scrolls the page
    // under it, as a finger does on a phone, along whichever direction it set off in.
    const oneFingerPan = Gesture.Pan()
      .maxPointers(1)
      .minDistance(10)
      .onBegin(() => {
        // A finger put down on a page that is still scrolling stops it, and is not a click.
        haltedFling.value = flinging.value
        if (!flinging.value) return
        cancelAnimation(flingDistance)
        flinging.value = false
      })
      .onStart((event) => {
        dragStartX.value = held ? event.x - event.translationX : offsetX.value
        dragStartY.value = held ? event.y - event.translationY : offsetY.value
        sentNotches.value = 0
        dragAxis.value = 0
      })
      .onUpdate((event) => {
        const viewportSize = { width: viewportWidth.value, height: viewportHeight.value }
        if (!held) {
          const next = clampTransform(
            { scale: scale.value, x: dragStartX.value + event.translationX, y: dragStartY.value + event.translationY },
            viewportSize,
            fittedSize(viewportSize, screen),
          )
          offsetX.value = next.x
          offsetY.value = next.y
          return
        }
        if (dragAxis.value === 0) dragAxis.value = Math.abs(event.translationY) >= Math.abs(event.translationX) ? 2 : 1
        const vertical = dragAxis.value === 2
        const notches = scrollNotches(
          vertical ? event.translationY : event.translationX,
          sentNotches.value,
          { scale: scale.value, x: offsetX.value, y: offsetY.value },
          viewportSize,
          screen,
        )
        if (notches === 0) return
        sentNotches.value += notches
        runOnJS(scrollAt)(dragStartX.value, dragStartY.value, vertical ? 0 : notches, vertical ? notches : 0)
      })
      .onEnd((event, success) => {
        if (!ANDROID || !held || !success || dragAxis.value === 0) return
        const vertical = dragAxis.value === 2
        const velocity = vertical ? event.velocityY : event.velocityX
        if (Math.abs(velocity) < FLING_MIN_VELOCITY) return
        flingDistance.value = vertical ? event.translationY : event.translationX
        flinging.value = true
        flingDistance.value = withDecay({ velocity, deceleration: FLING_DECELERATION }, () => {
          'worklet'
          flinging.value = false
        })
      })

    const tap = Gesture.Tap()
      .maxDistance(10)
      .onEnd((event, success) => {
        if (!success || haltedFling.value) return
        showTouch(event.x, event.y)
        runOnJS(clickAt)(event.x, event.y, 'left')
      })
    const longPress = Gesture.LongPress()
      .minDuration(450)
      .maxDistance(10)
      .onStart((event) => {
        showTouch(event.x, event.y)
        runOnJS(clickAt)(event.x, event.y, 'right')
      })
    const zoomTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd((event, success) => {
        if (!success) return
        const viewportSize = { width: viewportWidth.value, height: viewportHeight.value }
        const current = { scale: scale.value, x: offsetX.value, y: offsetY.value }
        const target = current.scale > 1.01 ? 1 : DOUBLE_TAP_ZOOM
        const point = { x: event.x, y: event.y }
        const next = pinchTransform(current, point, point, target / current.scale, viewportSize, fittedSize(viewportSize, screen))
        scale.value = withTiming(next.scale, { duration: 180 })
        offsetX.value = withTiming(next.x, { duration: 180 })
        offsetY.value = withTiming(next.y, { duration: 180 })
      })
    const viewGestures = Gesture.Simultaneous(pinch, twoFingerPan)
    return held
      // A second finger turns a touch into moving the view, so a pinch never clicks or scrolls.
      ? Gesture.Race(viewGestures, Gesture.Race(oneFingerPan, Gesture.Exclusive(longPress, tap)))
      : Gesture.Simultaneous(viewGestures, oneFingerPan, zoomTap)
  }, [
    clickAt, dragAxis, dragStartX, dragStartY, flingDistance, flinging, focalX, focalY, haltedFling, held, offsetX, offsetY,
    panX, panY, pinchScale, pinching, pointerOpacity, pointerX, pointerY, scale, screen, scrollAt, sentNotches, startScale,
    startX, startY, touchProgress, touchX, touchY, twoFingerPanning, twoFingers, viewportHeight, viewportWidth,
  ])

  const toggleControl = async () => {
    if (held) {
      control.release()
      setNotice(null)
      return
    }
    setTaking(true)
    setNotice(null)
    try {
      const result = await control.take()
      if (result === 'refused') setNotice(CONTROL_REFUSED_TEXT)
    } catch (error) {
      setNotice(error instanceof Error && error.message ? error.message : CONTROL_REFUSED_TEXT)
    } finally {
      setTaking(false)
    }
  }
  const sendText = () => {
    if (!text) return
    for (const event of textEvents(text)) send(event)
    setText('')
  }
  const paste = async () => {
    const pasted = await Clipboard.getStringAsync().catch(() => '')
    if (!pasted) {
      setNotice(CLIPBOARD_EMPTY_TEXT)
      return
    }
    for (const event of textEvents(pasted)) send(event)
  }

  const insets = useSafeAreaInsets()
  const dimensions = useWindowDimensions()
  const railWidth = landscape
    ? sideRailWidth({ width: dimensions.width - insets.left - insets.right, height: dimensions.height - insets.top - insets.bottom }, screen)
    : null
  const status = held ? "You're in control" : 'Watching'
  const statusLine = (
    <View style={[styles.statusLine, landscape && styles.statusLineWrapped]}>
      <View style={[styles.statusDot, { backgroundColor: held ? theme.green : theme.secondary }]} />
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[styles.statusText, { color: theme.text }]}>{status}</Text>
      {!connected ? <Text numberOfLines={1} style={[styles.statusDetail, { color: theme.secondary }]}>Reconnecting…</Text> : null}
      {connected && sending ? <Text numberOfLines={1} style={[styles.statusDetail, { color: theme.secondary }]}>Sending…</Text> : null}
    </View>
  )
  // On Android the hint goes once the user has done something on the screen.
  const hint = held && !(ANDROID && practised)
    ? <Text style={[styles.hint, { color: theme.secondary }]}>Tap to click, hold to right-click, drag to scroll. Use two fingers to zoom and move around.</Text>
    : null
  const controlButton = (
    <AppPressable
      accessibilityRole="button"
      accessibilityState={{ disabled: taking }}
      disabled={taking}
      onPress={() => { void toggleControl() }}
      style={({ pressed }) => [styles.button, styles.controlButton, { backgroundColor: theme.fillStrong }, (pressed || taking) && styles.pressed]}
    >
      <Text style={[styles.buttonText, { color: theme.text }]}>{held ? 'Hand back' : 'Take control'}</Text>
    </AppPressable>
  )
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.flex, landscape && styles.sideBySide]}>
      <GestureDetector gesture={gesture}>
        <View
          accessible
          accessibilityActions={ANDROID && held ? SCREEN_ACTIONS : undefined}
          accessibilityHint={ANDROID && held ? SCREEN_ACTIONS_HINT : undefined}
          accessibilityLabel="The workspace's screen"
          accessibilityRole="image"
          collapsable={false}
          onAccessibilityAction={ANDROID && held ? onScreenAction : undefined}
          onLayout={onLayout}
          style={[styles.viewport, { backgroundColor: theme.isDark ? '#000000' : theme.elevated2 }]}
        >
          {fitted.width > 0 ? (
            <Reanimated.View style={[{
              position: 'absolute',
              left: (viewport.width - fitted.width) / 2,
              top: (viewport.height - fitted.height) / 2,
              width: fitted.width,
              height: fitted.height,
            }, pictureStyle]}>
              {/* A picture that is no longer being kept up to date is dimmed on Android. */}
              <View style={[StyleSheet.absoluteFill, ANDROID && !connected && styles.stale]}>
                <FramePicture active={foreground} chatId={chatId} onConnection={setConnected} onGone={onGone} onPicture={onPicture} />
              </View>
              {ANDROID && held ? (
                <Reanimated.View pointerEvents="none" style={[styles.pointer, pointerStyle]}>
                  <View style={styles.pointerRing} />
                </Reanimated.View>
              ) : null}
            </Reanimated.View>
          ) : null}
          {ANDROID && held ? <Reanimated.View pointerEvents="none" style={[styles.touchRing, { backgroundColor: theme.accent }, touchStyle]} /> : null}
          {!hasPicture ? <View style={styles.loadingOverlay}><ActivityIndicator accessibilityLabel="Loading the screen" color={theme.secondary} /></View> : null}
        </View>
      </GestureDetector>
      <ControlsFrame railWidth={railWidth} theme={theme}>
        {typing ? null : landscape ? (
          <View style={styles.railStatus}>
            <View style={styles.railTop}>
              <MaterialIconButton icon="arrow.left" label={CLOSE_LABEL} onPress={onClose} />
              <View style={styles.statusCopy}>{statusLine}</View>
            </View>
            {hint}
            {controlButton}
          </View>
        ) : (
          <View style={styles.statusRow}>
            <View style={styles.statusCopy}>
              {statusLine}
              {hint}
            </View>
            {controlButton}
          </View>
        )}
        {typing && !connected ? <Text numberOfLines={1} style={[styles.statusDetail, { color: theme.secondary }]}>Reconnecting…</Text> : null}
        {notice ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: theme.orange }]}>{notice}</Text> : null}
        {held ? (
          <>
            <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.keys}>
              {KEYS.map((key) => (
                <AppPressable
                  accessibilityLabel={key.accessibilityLabel}
                  accessibilityRole="button"
                  key={key.keys}
                  onPress={() => send({ type: 'key', keys: key.keys })}
                  style={({ pressed }) => [styles.key, { backgroundColor: theme.fill, borderColor: theme.separator }, pressed && styles.pressed]}
                >
                  <Text style={[styles.keyText, { color: theme.text }]}>{key.label}</Text>
                </AppPressable>
              ))}
              {ANDROID ? (
                <AppPressable
                  accessibilityLabel="Paste from the clipboard"
                  accessibilityRole="button"
                  onPress={() => { void paste() }}
                  style={({ pressed }) => [styles.key, { backgroundColor: theme.fill, borderColor: theme.separator }, pressed && styles.pressed]}
                >
                  <Text style={[styles.keyText, { color: theme.text }]}>Paste</Text>
                </AppPressable>
              ) : null}
            </ScrollView>
            <View style={[styles.typeRow, { backgroundColor: theme.fill, borderColor: theme.separator }]}>
              {/*
                Often a password: nothing here is corrected or logged. On Android the field keeps the
                keyboard's own language and layout, and once its text is hidden a password manager
                may fill it.
              */}
              <TextInput
                accessibilityLabel="Text to type on the screen"
                autoCapitalize="none"
                autoComplete={ANDROID && hideText ? 'password' : 'off'}
                autoCorrect={false}
                disableFullscreenUI
                importantForAutofill={ANDROID && hideText ? 'yes' : 'no'}
                onChangeText={setText}
                onSubmitEditing={sendText}
                placeholder="Type on the screen"
                placeholderTextColor={ANDROID ? theme.secondary : theme.tertiary}
                returnKeyType="send"
                secureTextEntry={hideText}
                spellCheck={false}
                style={[styles.typeInput, { color: theme.text }]}
                submitBehavior="submit"
                textContentType="none"
                value={text}
              />
              <AppPressable
                accessibilityLabel={hideText ? 'Show what you type' : 'Hide what you type'}
                accessibilityRole="button"
                android_ripple={{ borderless: true }}
                hitSlop={6}
                onPress={() => setHideText((value) => !value)}
                style={({ pressed }) => [styles.typeButton, pressed && styles.pressed]}
              >
                {hideText ? <EyeOff color={theme.secondary} size={18} /> : <Eye color={theme.secondary} size={18} />}
              </AppPressable>
              <AppPressable
                accessibilityLabel="Type it"
                accessibilityRole="button"
                android_ripple={{ borderless: true }}
                accessibilityState={{ disabled: !text }}
                disabled={!text}
                hitSlop={6}
                onPress={sendText}
                style={({ pressed }) => [styles.typeButton, (pressed || !text) && styles.pressed]}
              >
                <SendHorizontal color={text ? theme.blue : theme.tertiary} size={18} />
              </AppPressable>
            </View>
          </>
        ) : null}
      </ControlsFrame>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sideBySide: { flexDirection: 'row' },
  header: { minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  headerSide: { width: 80 },
  headerTrailing: { alignItems: 'flex-end' },
  headerTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  headerButton: { fontSize: 17, fontWeight: '600' },
  appBar: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 8 },
  appBarTitle: { flex: 1, fontSize: 24 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 14 },
  messageText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  viewport: { flex: 1, overflow: 'hidden' },
  stale: { opacity: 0.5 },
  touchRing: { position: 'absolute', left: 0, top: 0, width: TOUCH_RING_SIZE, height: TOUCH_RING_SIZE, borderRadius: TOUCH_RING_SIZE / 2 },
  pointer: { position: 'absolute', left: 0, top: 0, width: POINTER_SIZE, height: POINTER_SIZE, borderRadius: POINTER_SIZE / 2, borderWidth: 1, borderColor: 'rgba(0, 0, 0, 0.6)' },
  pointerRing: { flex: 1, borderRadius: POINTER_SIZE / 2, borderWidth: 2, borderColor: '#FFFFFF', backgroundColor: 'rgba(0, 0, 0, 0.2)' },
  loadingOverlay: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  controls: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10, gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
  controlsScroll: { flexGrow: 0, maxHeight: '60%', borderTopWidth: StyleSheet.hairlineWidth },
  controlsContent: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10, gap: 10 },
  rail: { flexGrow: 0, borderStartWidth: StyleSheet.hairlineWidth },
  railContent: { paddingHorizontal: 12, paddingTop: 4 },
  railStatus: { gap: 10 },
  railTop: { flexDirection: 'row', alignItems: 'center', gap: 4, marginStart: -8 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  statusCopy: { flex: 1, minWidth: 0, gap: 3 },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  statusLineWrapped: { flexWrap: 'wrap', rowGap: 2 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { flexShrink: 1, fontSize: 15, fontWeight: '600' },
  statusDetail: { flexShrink: 1, fontSize: 13 },
  hint: { fontSize: 12.5, lineHeight: 17 },
  notice: { fontSize: 13, lineHeight: 18 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, paddingHorizontal: 18 },
  controlButton: { minWidth: 128 },
  retryButton: { minWidth: 160 },
  buttonText: { fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.6 },
  keys: { gap: 8 },
  key: { minWidth: 44, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  keyText: { fontSize: 14, fontWeight: '600' },
  typeRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 14, paddingRight: 6, gap: 4 },
  typeInput: { flex: 1, minHeight: 44, fontSize: 15, paddingVertical: 10 },
  typeButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
})
