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
import Eye from 'lucide-react-native/icons/eye'
import EyeOff from 'lucide-react-native/icons/eye-off'
import SendHorizontal from 'lucide-react-native/icons/send-horizontal'
import { Gesture, GestureDetector, GestureHandlerRootView, PointerType } from 'react-native-gesture-handler'
import Reanimated, { cancelAnimation, runOnJS, useAnimatedReaction, useAnimatedStyle, useSharedValue, withDecay, withDelay, withTiming } from 'react-native-reanimated'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import type { WorkspaceScreenInputEventInput } from '@pulpo/contracts'
import { ScreenSurfaceView, type ScreenPointer } from '../../native/ScreenSurfaceView'
import { useAccessibilityAnnouncement } from '../../platform/accessibilityAnnouncement'
import { showAlert } from '../../platform/materialActions'
import { MaterialButton, MaterialIconButton, MaterialLoading } from '../../platform/MaterialUI'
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
  resizedTransform,
  screenPoint,
  scrollNotches,
  sideRailSuits,
  sideRailWidth,
  wheelNotches,
  type Point,
  type Size,
  type ViewTransform,
} from './geometry'
import { InputQueue, textEvents, type InputSettled } from './inputQueue'
import { keepAwake, type KeepAwake } from './keepAwake'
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
const IDLE_HAND_BACK_TEXT = 'Control went back to the agent because the screen was left alone.'
const STILL_USING_TEXT = 'Still using the screen? Control goes back to the agent in a minute.'
const WATCHING_TAP_TEXT = 'Take control to use the screen.'
const IN_USE_ELSEWHERE_TEXT = 'In use on another device'
const CLIPBOARD_EMPTY_TEXT = 'There is no text to paste.'
const CLOSE_LABEL = 'Close workspace screen'
const SCREEN_ACTIONS_HINT = 'Acts where you last clicked, or in the middle of the screen. The keys and the text field that follow move around the screen and type on it.'

const ANDROID = Platform.OS === 'android'
const KEEP_AWAKE_TAG = 'workspace-screen'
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
/** Holding a finger still this long right-clicks where it is, or starts a drag once it moves. */
const HOLD_MS = 450
/** How far a held finger moves, in points, before it drags rather than right-clicks. */
const DRAG_SLOP = 6
/** How long a tap waits for a second one that makes it a double click. */
const DOUBLE_TAP_DELAY_MS = 250
/** The pointer's moves while dragging or hovering go at most this often; the last one always goes. */
const MOVE_INTERVAL_MS = 50
/** How often a viewer that is only watching asks whether someone else is in control. */
const STATUS_POLL_MS = 10_000
const ENTER: WorkspaceScreenInputEventInput = { type: 'key', keys: 'enter' }
/** Brings the 40-point keys to a 48-point target; the row pads itself to take it. */
const KEY_HIT_SLOP = { top: 4, bottom: 4 }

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
  | { kind: 'ready'; screen: Size; controlled: boolean }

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
      if (status.state === 'ready') setPhase({ kind: 'ready', screen: { width: status.width, height: status.height }, controlled: status.controlled })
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
            <LiveScreen backHandler={backHandler} chatId={chatId} controlledAtOpen={phase.controlled} landscape={landscape} onClose={onClose} onGone={onGone} screen={phase.screen} theme={theme} typing={typing} />
          ) : (
            <View style={styles.message}>
              {phase.kind === 'loading' ? <ScreenLoading theme={theme} /> : null}
              {phase.kind === 'none' ? <Text style={[styles.messageText, { color: theme.secondary }]}>{WORKSPACE_SCREEN_NONE_TEXT}</Text> : null}
              {phase.kind === 'unavailable' ? <Text style={[styles.messageText, { color: theme.secondary }]}>{WORKSPACE_SCREEN_UNAVAILABLE_TEXT}</Text> : null}
              {phase.kind === 'error' ? (
                <>
                  <Text style={[styles.messageText, { color: theme.secondary }]}>{phase.message}</Text>
                  {ANDROID ? (
                    <MaterialButton dense icon="arrow.clockwise" label="Try again" onPress={() => setAttempt((value) => value + 1)} variant="secondary" />
                  ) : (
                    <AppPressable accessibilityRole="button" onPress={() => setAttempt((value) => value + 1)} style={({ pressed }) => [styles.button, styles.retryButton, { backgroundColor: theme.fillStrong }, pressed && styles.pressed]}>
                      <Text style={[styles.buttonText, { color: theme.text }]}>Try again</Text>
                    </AppPressable>
                  )}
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

/** Material's loading indicator on Android, the system spinner on iOS. */
function ScreenLoading({ theme }: { theme: AppTheme }) {
  if (!ANDROID) return <ActivityIndicator accessibilityLabel="Loading the screen" color={theme.secondary} />
  return (
    <View accessible accessibilityLabel="Loading the screen" accessibilityRole="progressbar">
      <MaterialLoading />
    </View>
  )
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

function LiveScreen({ chatId, screen, controlledAtOpen, onGone, onClose, backHandler, landscape, typing, theme }: {
  chatId: string
  screen: Size
  /** A viewer held control when the screen was opened, from this device or another. */
  controlledAtOpen: boolean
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
  // Android only: input is taking a while to reach the workspace, the hint has done its job, how
  // long to keep the phone awake, and whether someone else held control when last asked.
  const [sending, setSending] = useState(false)
  const [practised, setPractised] = useState(false)
  const [awake, setAwake] = useState<Exclude<KeepAwake['kind'], 'handBack'>>('awake')
  const [elsewhere, setElsewhere] = useState(ANDROID && controlledAtOpen)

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
  // password manager or the messages, renewals only pause: coming back before the server lets
  // control lapse takes it up again. Later than that, the agent may have moved on, so the user is
  // told and takes control again if they still want it.
  const away = useRef(false)
  useEffect(() => {
    if (!foreground) {
      if (!ANDROID) {
        control.release()
        return
      }
      away.current = true
      control.pause()
      return
    }
    if (!away.current) return
    away.current = false
    if (control.resume()) setNotice(CONTROL_AWAY_TEXT)
  }, [control, foreground])
  useEffect(() => onNetworkReturn(() => {
    if (!away.current) control.renewNow()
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

  // What keeps the phone awake on Android: the user's own touches and keys, and while only
  // watching, new pictures too. See keepAwake.ts.
  const activity = useRef<{ inputAt: number | null; pictureAt: number }>({ inputAt: Date.now(), pictureAt: Date.now() })
  const awakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reviewAwake = useCallback(function review() {
    if (!ANDROID) return
    if (awakeTimer.current) clearTimeout(awakeTimer.current)
    awakeTimer.current = null
    const state = keepAwake(Date.now(), { held: control.isHeld, ...activity.current })
    if (state.kind === 'handBack') {
      activity.current.inputAt = null
      control.release()
      setNotice(IDLE_HAND_BACK_TEXT)
      setAwake('idle')
      return
    }
    setAwake(state.kind)
    if (state.kind !== 'idle') awakeTimer.current = setTimeout(review, state.until - Date.now())
  }, [control])
  const noteInput = useCallback(() => {
    if (!ANDROID) return
    activity.current.inputAt = Date.now()
    reviewAwake()
  }, [reviewAwake])
  // Opening the viewer, coming back to it and taking control count as doing something.
  useEffect(() => {
    if (foreground) noteInput()
  }, [foreground, noteInput])
  useEffect(() => {
    if (held) noteInput()
    else reviewAwake()
  }, [held, noteInput, reviewAwake])
  useEffect(() => () => { if (awakeTimer.current) clearTimeout(awakeTimer.current) }, [])
  useScreenAwake(foreground && awake !== 'idle')

  const onPicture = useCallback(() => {
    setHasPicture(true)
    if (!ANDROID) return
    activity.current.pictureAt = Date.now()
    if (!control.isHeld) reviewAwake()
  }, [control, reviewAwake])

  // Android: while only watching, asks now and then whether another device holds control, so
  // taking it is not a surprise there.
  useEffect(() => {
    if (!ANDROID) return
    if (held) {
      setElsewhere(false)
      return
    }
    if (!foreground) return
    const controller = new AbortController()
    const timer = setInterval(() => {
      void fetchWorkspaceScreenStatus(chatId, controller.signal).then((status) => {
        if (!controller.signal.aborted && status.state === 'ready') setElsewhere(status.controlled)
      }, () => undefined)
    }, STATUS_POLL_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [chatId, foreground, held])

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
    // On Android a new width (a turn, a fold, a split window) keeps the same part of the screen in the middle.
    const resized = ANDROID && previous.width > 0 && previous.width !== width
    const kept = (transform: ViewTransform) => resized ? resizedTransform(transform, previous, size, screen) : clampTransform(transform, size, fitted)
    let next: ViewTransform
    if (typing) {
      if (!beforeKeyboard.current && previous.width === width && height < previous.height) beforeKeyboard.current = { transform: current, viewport: previous }
      const base = beforeKeyboard.current
      next = base ? keyboardTransform(base.transform, base.viewport, size, screen, lastPoint.current) : kept(current)
    } else {
      next = beforeKeyboard.current ? clampTransform(beforeKeyboard.current.transform, size, fitted) : kept(current)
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
  const send = useCallback((event: WorkspaceScreenInputEventInput, settled?: InputSettled) => {
    if (!control.isHeld) return
    setNotice(null)
    if (ANDROID) {
      setPractised(true)
      noteInput()
    }
    input.push(event, settled)
  }, [control, input, noteInput])
  const clickScreen = useCallback((point: Point, button: 'left' | 'right', count: 1 | 2 = 1) => {
    lastPoint.current = point
    if (button === 'right') void Haptics.selectionAsync(Haptics.AndroidHaptics.Context_Click)
    send({ type: 'click', x: point.x, y: point.y, button, count })
  }, [send])
  const clickAt = useCallback((x: number, y: number, button: 'left' | 'right', count: 1 | 2 = 1) => {
    const point = pointAt(x, y)
    if (point) clickScreen(point, button, count)
  }, [clickScreen, pointAt])
  const scrollAt = useCallback((x: number, y: number, dx: number, dy: number) => {
    const point = pointAt(x, y)
    if (point) send({ type: 'scroll', x: point.x, y: point.y, dx, dy })
  }, [pointAt, send])

  // Android: the pointer is pressed, moved and let go for a drag (selecting text, a slider, moving
  // a window), and follows a mouse that hovers. Moves go a few times a second, the last one always.
  /** Where the pressed button is on the workspace's screen while a drag goes on. */
  const dragging = useRef<Point | null>(null)
  const moves = useRef<{ at: number; timer: ReturnType<typeof setTimeout> | null; point: Point | null }>({ at: 0, timer: null, point: null })
  const stopMoves = useCallback(() => {
    if (moves.current.timer) clearTimeout(moves.current.timer)
    moves.current.timer = null
    moves.current.point = null
  }, [])
  const moveTo = useCallback((point: Point) => {
    const state = moves.current
    state.point = point
    const wait = state.at + MOVE_INTERVAL_MS - Date.now()
    if (wait <= 0) {
      state.at = Date.now()
      state.point = null
      send({ type: 'move', x: point.x, y: point.y })
      return
    }
    if (state.timer) return
    state.timer = setTimeout(() => {
      state.timer = null
      if (!state.point) return
      state.at = Date.now()
      send({ type: 'move', x: state.point.x, y: state.point.y })
      state.point = null
    }, wait)
  }, [send])
  const pressAt = useCallback((x: number, y: number) => {
    const point = pointAt(x, y)
    if (!point || !control.isHeld) return
    lastPoint.current = point
    dragging.current = point
    send({ type: 'down', x: point.x, y: point.y, button: 'left' })
  }, [control, pointAt, send])
  const dragTo = useCallback((x: number, y: number) => {
    if (!dragging.current) return
    const point = pointAt(x, y)
    if (!point) return
    dragging.current = point
    moveTo(point)
  }, [moveTo, pointAt])
  const letGo = useCallback((x: number, y: number) => {
    const last = dragging.current
    if (!last) return
    dragging.current = null
    stopMoves()
    const point = pointAt(x, y) ?? last
    lastPoint.current = point
    send({ type: 'up', x: point.x, y: point.y, button: 'left' })
  }, [pointAt, send, stopMoves])
  const hoverAt = useCallback((x: number, y: number) => {
    if (dragging.current) return
    const point = pointAt(x, y)
    if (point) moveTo(point)
  }, [moveTo, pointAt])
  // A held finger ticks once when the hold is felt; lifting it without moving then right-clicks.
  // A mouse has its own right button, so a slow press of its main one stays a click.
  const holdStarted = useCallback(() => {
    void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press)
  }, [])
  const heldClickAt = useCallback((x: number, y: number, button: 'left' | 'right') => {
    const point = pointAt(x, y)
    if (!point) return
    lastPoint.current = point
    send({ type: 'click', x: point.x, y: point.y, button, count: 1 })
  }, [pointAt, send])
  useEffect(() => {
    if (held) return
    dragging.current = null
    stopMoves()
  }, [held, stopMoves])
  useEffect(() => stopMoves, [stopMoves])

  // Android: a mouse's wheel and right button, which the gestures above never see.
  const wheelCarry = useRef({ x: 0, y: 0 })
  const mouse = useMemo<ScreenPointer>(() => ({
    onWheel: (wheel) => {
      const point = pointAt(wheel.x, wheel.y)
      if (!point) return
      const across = wheelNotches(wheelCarry.current.x, wheel.horizontal)
      // The wheel turned away from the user (up) moves up the page, as a negative `dy`.
      const down = wheelNotches(wheelCarry.current.y, -wheel.vertical)
      wheelCarry.current = { x: across.carry, y: down.carry }
      if (across.notches !== 0 || down.notches !== 0) send({ type: 'scroll', x: point.x, y: point.y, dx: across.notches, dy: down.notches })
    },
    onSecondaryClick: (x, y) => clickAt(x, y, 'right'),
  }), [clickAt, pointAt, send])
  const hintTakeControl = useCallback(() => setNotice(WATCHING_TAP_TEXT), [])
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
  // Android: a finger held still and then moved, or a mouse dragged, presses the pointer and drags.
  const holdActive = useSharedValue(false)
  const holdMoved = useSharedValue(false)
  const holdX = useSharedValue(0)
  const holdY = useSharedValue(0)
  const mouseDrag = useSharedValue(false)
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
    // under it, as a finger does on a phone, along whichever direction it set off in. On Android a
    // mouse dragged in control drags on the screen instead, as it would on a computer.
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
        mouseDrag.value = ANDROID && held && event.pointerType === PointerType.MOUSE
        if (mouseDrag.value) runOnJS(pressAt)(dragStartX.value, dragStartY.value)
      })
      .onUpdate((event) => {
        if (mouseDrag.value) {
          runOnJS(dragTo)(event.x, event.y)
          return
        }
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
        if (!ANDROID || !held || !success || mouseDrag.value || dragAxis.value === 0) return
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
      .onFinalize((event) => {
        if (!mouseDrag.value) return
        mouseDrag.value = false
        runOnJS(letGo)(event.x, event.y)
      })

    const tap = Gesture.Tap()
      .maxDistance(10)
      .onEnd((event, success) => {
        if (!success || haltedFling.value) return
        showTouch(event.x, event.y)
        runOnJS(clickAt)(event.x, event.y, 'left')
      })
    const longPress = Gesture.LongPress()
      .minDuration(HOLD_MS)
      .maxDistance(10)
      .onStart((event) => {
        showTouch(event.x, event.y)
        runOnJS(clickAt)(event.x, event.y, 'right')
      })
    // Android in control: a second tap right after the first double-clicks. A single tap waits that
    // long to go, as with remote desktops, since two clicks a network trip apart are no double click.
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDistance(10)
      .maxDelay(DOUBLE_TAP_DELAY_MS)
      .onEnd((event, success) => {
        if (!success || haltedFling.value) return
        showTouch(event.x, event.y)
        runOnJS(clickAt)(event.x, event.y, 'left', 2)
      })
    // A finger held still right-clicks when lifted, or presses and drags once it moves.
    const holdPan = Gesture.Pan()
      .maxPointers(1)
      .activateAfterLongPress(HOLD_MS)
      .onStart((event) => {
        holdActive.value = true
        holdMoved.value = false
        holdX.value = event.x
        holdY.value = event.y
        showTouch(event.x, event.y)
        if (event.pointerType !== PointerType.MOUSE) runOnJS(holdStarted)()
      })
      .onUpdate((event) => {
        if (!holdMoved.value) {
          if (Math.hypot(event.x - holdX.value, event.y - holdY.value) < DRAG_SLOP) return
          holdMoved.value = true
          runOnJS(pressAt)(holdX.value, holdY.value)
        }
        runOnJS(dragTo)(event.x, event.y)
      })
      .onEnd((event, success) => {
        if (success && !holdMoved.value) runOnJS(heldClickAt)(holdX.value, holdY.value, event.pointerType === PointerType.MOUSE ? 'left' : 'right')
      })
      .onFinalize((event) => {
        if (!holdActive.value) return
        holdActive.value = false
        // Whatever ended the drag, the button is let go, so nothing stays pressed on the screen.
        if (holdMoved.value) runOnJS(letGo)(event.x, event.y)
      })
    const hover = Gesture.Hover().onUpdate((event) => {
      runOnJS(hoverAt)(event.x, event.y)
    })
    // Android while watching: a tap says how to use the screen.
    const watchTap = Gesture.Tap()
      .maxDistance(10)
      .onEnd((_event, success) => {
        if (success) runOnJS(hintTakeControl)()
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
    if (!held) return Gesture.Simultaneous(viewGestures, oneFingerPan, ANDROID ? Gesture.Exclusive(zoomTap, watchTap) : zoomTap)
    // A second finger turns a touch into moving the view, so a pinch never clicks or scrolls.
    if (!ANDROID) return Gesture.Race(viewGestures, Gesture.Race(oneFingerPan, Gesture.Exclusive(longPress, tap)))
    return Gesture.Simultaneous(
      Gesture.Race(viewGestures, Gesture.Race(oneFingerPan, holdPan, Gesture.Exclusive(doubleTap, tap))),
      hover,
    )
  }, [
    clickAt, dragAxis, dragStartX, dragStartY, dragTo, flingDistance, flinging, focalX, focalY, haltedFling, heldClickAt, held,
    hintTakeControl, holdActive, holdMoved, holdStarted, holdX, holdY, hoverAt, letGo, mouseDrag, offsetX, offsetY, panX, panY,
    pinchScale, pinching, pointerOpacity, pointerX, pointerY, pressAt, scale, screen, scrollAt, sentNotches, startScale,
    startX, startY, touchProgress, touchX, touchY, twoFingerPanning, twoFingers, viewportHeight, viewportWidth,
  ])

  const takeControl = async () => {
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
  const toggleControl = () => {
    if (held) {
      control.release()
      setNotice(null)
      return
    }
    if (!elsewhere) {
      void takeControl()
      return
    }
    showAlert('Take over the screen?', "It's in use on another device. Taking control here ends control there.", [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Take over', onPress: () => { void takeControl() } },
    ])
  }
  const sendText = () => {
    if (!text) return
    for (const event of textEvents(text)) send(event)
    setText('')
  }
  /**
   * Android: types what is in the field, then presses Enter when the keyboard's action key asked
   * for it (alone, when the field is empty). The field empties at once; what does not reach the
   * workspace (a failed request, control lost meanwhile) comes back into it, ahead of anything
   * typed since.
   */
  const typeOnScreen = (pressEnter: boolean) => {
    if (!control.isHeld) return
    const typed = text
    const events = textEvents(typed)
    if (!events.length && !pressEnter) return
    setText('')
    const unsent: Array<string | null> = events.map(() => null)
    let waiting = events.length
    events.forEach((event, index) => {
      send(event, (sent) => {
        if (!sent && event.type === 'text') unsent[index] = event.text
        waiting -= 1
        const back = unsent.filter((chunk) => chunk !== null).join('')
        if (waiting === 0 && back) setText((current) => back + current)
      })
    })
    if (pressEnter) send(ENTER)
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
  const status = held ? "You're in control" : elsewhere ? IN_USE_ELSEWHERE_TEXT : 'Watching'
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
    ? (
      <Text style={[styles.hint, { color: theme.secondary }]}>
        {ANDROID
          ? 'Tap to click, double-tap to double-click, hold to right-click, hold and move to drag, and drag to scroll. Use two fingers to zoom and move around.'
          : 'Tap to click, hold to right-click, drag to scroll. Use two fingers to zoom and move around.'}
      </Text>
    )
    : null
  const controlButton = ANDROID ? (
    <View style={landscape ? styles.railButton : undefined}>
      <MaterialButton dense label={held ? 'Hand back' : 'Take control'} loading={taking} onPress={toggleControl} variant={held ? 'secondary' : 'primary'} />
    </View>
  ) : (
    <AppPressable
      accessibilityRole="button"
      accessibilityState={{ disabled: taking }}
      disabled={taking}
      onPress={toggleControl}
      style={({ pressed }) => [styles.button, styles.controlButton, { backgroundColor: theme.fillStrong }, (pressed || taking) && styles.pressed]}
    >
      <Text style={[styles.buttonText, { color: theme.text }]}>{held ? 'Hand back' : 'Take control'}</Text>
    </AppPressable>
  )
  return (
    <KeyboardAvoidingView behavior="padding" onTouchStart={ANDROID ? noteInput : undefined} style={[styles.flex, landscape && styles.sideBySide]}>
      <ScreenSurfaceView excludeEdges={held} immersive={landscape} pointer={held ? mouse : undefined} style={styles.flex}>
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
            {!hasPicture ? <View style={styles.loadingOverlay}><ScreenLoading theme={theme} /></View> : null}
          </View>
        </GestureDetector>
      </ScreenSurfaceView>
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
        {ANDROID && held && awake === 'asking' ? (
          <View style={styles.question}>
            <Text accessibilityLiveRegion="assertive" style={[styles.questionText, { color: theme.text }]}>{STILL_USING_TEXT}</Text>
            <MaterialButton dense label="Keep control" onPress={noteInput} variant="plain" />
          </View>
        ) : null}
        {held ? (
          <>
            <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.keys, ANDROID && styles.materialKeys]}>
              {KEYS.map((key) => (
                <AppPressable
                  accessibilityLabel={key.accessibilityLabel}
                  accessibilityRole="button"
                  hitSlop={ANDROID ? KEY_HIT_SLOP : undefined}
                  key={key.keys}
                  onPress={() => send({ type: 'key', keys: key.keys })}
                  style={({ pressed }) => [styles.key, ANDROID && styles.materialKey, { backgroundColor: theme.fill, borderColor: theme.separator }, pressed && styles.pressed]}
                >
                  <Text style={[styles.keyText, { color: theme.text }]}>{key.label}</Text>
                </AppPressable>
              ))}
              {ANDROID ? (
                <AppPressable
                  accessibilityLabel="Paste from the clipboard"
                  accessibilityRole="button"
                  hitSlop={KEY_HIT_SLOP}
                  onPress={() => { void paste() }}
                  style={({ pressed }) => [styles.key, styles.materialKey, { backgroundColor: theme.fill, borderColor: theme.separator }, pressed && styles.pressed]}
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
                onChangeText={ANDROID ? (value) => { setText(value); noteInput() } : setText}
                onSubmitEditing={ANDROID ? () => typeOnScreen(true) : sendText}
                placeholder="Type on the screen"
                placeholderTextColor={ANDROID ? theme.secondary : theme.tertiary}
                returnKeyType={ANDROID ? 'go' : 'send'}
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
                onPress={ANDROID ? () => typeOnScreen(false) : sendText}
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
  question: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  questionText: { flex: 1, minWidth: 160, fontSize: 14, lineHeight: 20 },
  railButton: { alignSelf: 'flex-start' },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, paddingHorizontal: 18 },
  controlButton: { minWidth: 128 },
  retryButton: { minWidth: 160 },
  buttonText: { fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.6 },
  keys: { gap: 8 },
  materialKeys: { paddingVertical: 4 },
  key: { minWidth: 44, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  materialKey: { minWidth: 48, minHeight: 40, borderRadius: 8, borderWidth: 1, paddingHorizontal: 16 },
  keyText: { fontSize: 14, fontWeight: '600' },
  typeRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 14, paddingRight: 6, gap: 4 },
  typeInput: { flex: 1, minHeight: 44, fontSize: 15, paddingVertical: 10 },
  typeButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
})
