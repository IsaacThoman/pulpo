import { correctOptions, isCorrectAnswer, isSelectAllQuestion, quizFlashcards, quizResultsMessage, quizScore, type Quiz, type QuizAnswer, type QuizCard as Flashcard, type QuizQuestion } from '@pulpo/client-core/quiz'
import { useQueryClient } from '@tanstack/react-query'
import { Haptics } from '../../platform/haptics'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, ActivityIndicator, Platform, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import { AppPressable, SCROLL_PRESS_DELAY } from '../../platform/AppPressable'
import Reanimated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { SafeMarkdown } from '../../components/SafeMarkdown'
import { PrimaryButton, Segmented } from '../../mockup5/src/components/PrototypeUI'
import { SymbolView } from '../../platform/SymbolView'
import { showAlert } from '../../platform/materialActions'
import { showSnackbar } from '../../platform/snackbar'
import { useAppTheme } from '../../theme'
import { useFilesEnabled } from '../files/availability'
import { filesErrorMessage } from '../files/display'
import { useFilesNamespace } from '../files/useFilesNamespace'
import { QuizComposerContext } from './composer'
import { saveQuizToFiles, shareQuiz } from './export'
import { EMPTY_QUIZ_PROGRESS, useQuizProgress, type QuizProgress } from './progress'

type Mode = NonNullable<QuizProgress['mode']>
const FLASHCARD_MIN_HEIGHT = 170
const FLIP_PERSPECTIVE = 1000
const FLIP_TIMING = { duration: 450, easing: Easing.inOut(Easing.cubic), reduceMotion: ReduceMotion.System } as const
const MODES = [{ value: 'quiz', label: 'Quiz' }, { value: 'flashcards', label: 'Flashcards' }] as const

/**
 * An interactive quiz: its questions one at a time, answered by tapping an option, then the score;
 * and its flashcards. `progressKey` (the quiz's source) keeps the user's place across remounts.
 */
export function QuizCard({ quiz, progressKey, exportable = true }: { quiz: Quiz; progressKey: string; exportable?: boolean }) {
  const theme = useAppTheme()
  const progress = useQuizProgress((state) => state.progress[progressKey]) ?? EMPTY_QUIZ_PROGRESS
  const update = useQuizProgress((state) => state.update)
  const cards = useMemo(() => quizFlashcards(quiz), [quiz])
  const hasQuestions = quiz.questions.length > 0
  const mode: Mode = hasQuestions ? progress.mode ?? 'quiz' : 'flashcards'
  return (
    <View style={[styles.card, { borderColor: theme.separator, backgroundColor: theme.fill }]} testID="quiz-card">
      <View style={styles.header}>
        <SymbolView name="checklist" size={16} tintColor={theme.secondary} />
        <Text accessibilityRole="header" numberOfLines={2} style={[styles.title, { color: theme.text }]}>{quiz.title ?? (hasQuestions ? 'Quiz' : 'Flashcards')}</Text>
        {exportable ? <QuizExportActions quiz={quiz} /> : null}
      </View>
      {hasQuestions && cards.length ? (
        <View style={styles.modes}>
          <Segmented label="Mode" options={MODES} value={mode} onChange={(next) => update(progressKey, { mode: next })} />
        </View>
      ) : null}
      {mode === 'quiz'
        ? progress.finished
          ? <QuizResults quiz={quiz} progress={progress} progressKey={progressKey} />
          // Keyed by question so an unchecked selection doesn't carry over to the next one.
          : <QuizQuestionView key={progress.question} quiz={quiz} progress={progress} progressKey={progressKey} />
        : <Flashcards cards={cards} index={progress.card} onChange={(card) => update(progressKey, { card })} />}
    </View>
  )
}

/** Shown in place of a quiz while the model is still writing it. */
export function QuizBuildingCard() {
  const theme = useAppTheme()
  return (
    <View accessibilityLabel="Building quiz" style={[styles.card, styles.building, { borderColor: theme.separator, backgroundColor: theme.fill }]}>
      <ActivityIndicator size="small" color={theme.secondary} />
      <Text style={[styles.buildingLabel, { color: theme.secondary }]}>Building quiz…</Text>
    </View>
  )
}

function QuizQuestionView({ quiz, progress, progressKey }: { quiz: Quiz; progress: QuizProgress; progressKey: string }) {
  const theme = useAppTheme()
  const update = useQuizProgress((state) => state.update)
  const answer = useQuizProgress((state) => state.answer)
  const index = Math.min(progress.question, quiz.questions.length - 1)
  const question = quiz.questions[index]!
  const multiple = isSelectAllQuestion(question)
  // Options ticked in a select-all question, until the answer is checked.
  const [selection, setSelection] = useState<number[]>([])
  const chosen = progress.answers[index]
  const answered = chosen !== undefined
  const last = index === quiz.questions.length - 1
  const checking = multiple && !answered && selection.length > 0
  const lockIn = (value: QuizAnswer) => {
    if (answered) return
    answer(progressKey, index, value)
    Haptics.notificationAsync(isCorrectAnswer(question, value) ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error)
  }
  const choose = (option: number) => {
    if (answered) return
    if (!multiple) return lockIn(option)
    Haptics.selectionAsync()
    setSelection((current) => current.includes(option) ? current.filter((item) => item !== option) : [...current, option].sort((a, b) => a - b))
  }
  const isChosen = (option: number) => answered ? (Array.isArray(chosen) ? chosen.includes(option) : chosen === option) : selection.includes(option)
  return (
    <View style={styles.body}>
      <Text style={[styles.counter, { color: theme.secondary }]}>{`Question ${index + 1} of ${quiz.questions.length}${multiple ? ' · Select all that apply' : ''}`}</Text>
      <SafeMarkdown large>{question.prompt}</SafeMarkdown>
      <View accessibilityRole={multiple ? undefined : 'radiogroup'} style={styles.options}>
        {question.options.map((option, optionIndex) => (
          <OptionRow
            key={optionIndex}
            answered={answered}
            chosen={isChosen(optionIndex)}
            correct={correctOptions(question).includes(optionIndex)}
            multiple={multiple}
            onPress={() => choose(optionIndex)}
            text={option}
          />
        ))}
      </View>
      {answered ? <Feedback question={question} chosen={chosen} /> : question.hint ? <Hint key={index} text={question.hint} /> : null}
      <View style={styles.footer}>
        <QuestionDots quiz={quiz} answers={progress.answers} current={index} onSelect={(question) => update(progressKey, { question })} />
        <AppPressable
          accessibilityRole="button"
          onPress={() => checking ? lockIn(selection) : update(progressKey, last ? { finished: true } : { question: index + 1 })}
          style={({ pressed }) => [styles.pill, { backgroundColor: answered || checking ? theme.accent : theme.fillStrong }, pressed && styles.pressed]}
        >
          <Text style={[styles.pillLabel, { color: answered || checking ? theme.accentText : theme.text }]}>{checking ? 'Check' : last ? 'See results' : 'Next'}</Text>
        </AppPressable>
      </View>
    </View>
  )
}

/** A radio row, or a checkbox row in a select-all question. */
function OptionRow({ text, answered, chosen, correct, multiple, onPress }: { text: string; answered: boolean; chosen: boolean; correct: boolean; multiple: boolean; onPress: () => void }) {
  const theme = useAppTheme()
  // Once answered, the right options are marked, and the chosen ones too when they were wrong.
  const tone = !answered ? null : correct ? theme.green : chosen ? theme.red : null
  const ticked = !answered && chosen
  // A right option left unticked in a select-all question.
  const missed = answered && multiple && correct && !chosen
  return (
    <AppPressable
      accessibilityRole={multiple ? 'checkbox' : 'radio'}
      accessibilityState={{ checked: chosen, disabled: answered }}
      accessibilityLabel={[text, answered && correct ? 'correct answer' : null, missed ? 'not selected' : null, answered && chosen && !correct ? 'incorrect' : null].filter(Boolean).join(', ')}
      disabled={answered}
      onPress={onPress}
      // Options sit in a scrolling chat: Android ripples only once a touch is not the start of a fling.
      unstable_pressDelay={SCROLL_PRESS_DELAY}
      style={({ pressed }) => [
        styles.option,
        { borderColor: tone ?? (ticked ? theme.accent : theme.separator), backgroundColor: tone ? `${tone}1A` : theme.elevated },
        answered && !tone && styles.dimmed,
        missed && styles.missed,
        pressed && styles.pressed,
      ]}
    >
      {missed ? (
        <SymbolView name="checkmark.circle" size={22} tintColor={theme.green} />
      ) : tone ? (
        <SymbolView name={correct ? 'checkmark.circle.fill' : 'xmark.circle.fill'} size={22} tintColor={tone} />
      ) : ticked ? (
        <View style={[styles.radio, styles.checkbox, styles.ticked, { borderColor: theme.accent, backgroundColor: theme.accent }]}>
          <SymbolView name="checkmark" size={13} tintColor={theme.accentText} weight="bold" />
        </View>
      ) : (
        <View style={[styles.radio, multiple && styles.checkbox, { borderColor: theme.tertiary }]} />
      )}
      {/* The row takes the tap, not the text. */}
      <View pointerEvents="none" style={styles.optionText}>
        <SafeMarkdown selectable={false}>{text}</SafeMarkdown>
      </View>
    </AppPressable>
  )
}

function Feedback({ question, chosen }: { question: QuizQuestion; chosen: QuizAnswer }) {
  const theme = useAppTheme()
  const correct = isCorrectAnswer(question, chosen)
  return (
    <View style={[styles.feedback, { backgroundColor: theme.fill }]}>
      <Text style={[styles.feedbackLabel, { color: correct ? theme.green : theme.red }]}>{correct ? 'Correct' : 'Not quite'}</Text>
      {question.explanation ? <SafeMarkdown compact>{question.explanation}</SafeMarkdown> : null}
    </View>
  )
}

function Hint({ text }: { text: string }) {
  const theme = useAppTheme()
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.hint}>
      <AppPressable accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={6} onPress={() => setOpen((value) => !value)} style={styles.hintTrigger}>
        <SymbolView name="lightbulb.fill" size={14} tintColor={theme.orange} />
        <Text style={[styles.hintLabel, { color: theme.secondary }]}>{open ? 'Hide hint' : 'Show hint'}</Text>
      </AppPressable>
      {open ? <SafeMarkdown compact>{text}</SafeMarkdown> : null}
    </View>
  )
}

const DOT_SIZE = 30
const DOT_GAP = 6

function QuestionDots({ quiz, answers, current, onSelect }: { quiz: Quiz; answers: QuizProgress['answers']; current: number | null; onSelect: (question: number) => void }) {
  const theme = useAppTheme()
  const scroll = useRef<ScrollView>(null)
  // Keeps the current question in view in a long quiz.
  useEffect(() => {
    if (current !== null) scroll.current?.scrollTo({ x: Math.max(0, (current - 2) * (DOT_SIZE + DOT_GAP)), animated: true })
  }, [current])
  return (
    <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} style={styles.dotsScroll} contentContainerStyle={styles.dots}>
      {quiz.questions.map((question, index) => {
        const chosen = answers[index]
        const tone = chosen === undefined ? null : isCorrectAnswer(question, chosen) ? theme.green : theme.red
        const state = chosen === undefined ? '' : isCorrectAnswer(question, chosen) ? ', correct' : ', incorrect'
        return (
          <AppPressable
            accessibilityLabel={`Question ${index + 1}${state}`}
            accessibilityRole="button"
            accessibilityState={{ selected: index === current }}
            hitSlop={3}
            key={index}
            onPress={() => onSelect(index)}
            style={({ pressed }) => [
              styles.dot,
              { backgroundColor: tone ? `${tone}26` : theme.fillStrong, borderColor: index === current ? theme.text : 'transparent' },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.dotLabel, { color: tone ?? theme.secondary }]}>{index + 1}</Text>
          </AppPressable>
        )
      })}
    </ScrollView>
  )
}

function QuizResults({ quiz, progress, progressKey }: { quiz: Quiz; progress: QuizProgress; progressKey: string }) {
  const theme = useAppTheme()
  const sendToComposer = useContext(QuizComposerContext)
  const update = useQuizProgress((state) => state.update)
  const retake = useQuizProgress((state) => state.retake)
  const { correct, total } = quizScore(quiz, progress.answers)
  return (
    <View style={[styles.body, styles.results]}>
      <Text accessibilityLabel={`${correct} of ${total} correct`} style={[styles.score, { color: theme.text }]}>{`${correct}/${total}`}</Text>
      <Text style={[styles.scoreDetail, { color: theme.secondary }]}>{correct === total ? 'All correct' : `${Math.round((correct / total) * 100)}% correct`}</Text>
      <QuestionDots quiz={quiz} answers={progress.answers} current={null} onSelect={(question) => update(progressKey, { question, finished: false })} />
      <View style={styles.resultActions}>
        {sendToComposer ? <PrimaryButton label="Send results" icon="paperplane.fill" onPress={() => sendToComposer(quizResultsMessage(quiz, progress.answers))} /> : null}
        <PrimaryButton label="Retake" icon="arrow.counterclockwise" variant="secondary" onPress={() => retake(progressKey)} />
      </View>
    </View>
  )
}

function Flashcards({ cards, index, onChange }: { cards: Flashcard[]; index: number; onChange: (card: number) => void }) {
  const theme = useAppTheme()
  const current = Math.min(index, cards.length - 1)
  return (
    <View style={styles.body}>
      {/* Keyed by card so a new card starts on its front instead of turning back over with its answer showing. */}
      <FlipCard key={current} card={cards[current]!} />
      <View style={styles.cardNav}>
        <RoundButton disabled={current === 0} icon="chevron.left" label="Previous card" onPress={() => onChange(current - 1)} />
        <Text style={[styles.cardCount, { color: theme.secondary }]}>{`${current + 1} / ${cards.length}`}</Text>
        <RoundButton disabled={current === cards.length - 1} icon="chevron.right" label="Next card" onPress={() => onChange(current + 1)} />
      </View>
    </View>
  )
}

/** A flashcard that turns over in 3D when tapped. Its height fits the taller side, so it keeps its size as it turns. */
function FlipCard({ card }: { card: Flashcard }) {
  const theme = useAppTheme()
  const [back, setBack] = useState(false)
  const [height, setHeight] = useState(FLASHCARD_MIN_HEIGHT)
  const rotation = useSharedValue(0)
  const flip = () => {
    setBack(!back)
    rotation.value = withTiming(back ? 0 : 180, FLIP_TIMING)
  }
  const measure = (event: LayoutChangeEvent) => {
    const next = Math.ceil(event.nativeEvent.layout.height)
    setHeight((current) => Math.max(current, next))
  }
  // Each side also hides past the halfway point: Android doesn't always honor backfaceVisibility.
  const frontStyle = useAnimatedStyle(() => ({
    opacity: rotation.value < 90 ? 1 : 0,
    transform: [{ perspective: FLIP_PERSPECTIVE }, { rotateY: `${rotation.value}deg` }],
  }))
  const backStyle = useAnimatedStyle(() => ({
    opacity: rotation.value < 90 ? 0 : 1,
    transform: [{ perspective: FLIP_PERSPECTIVE }, { rotateY: `${rotation.value + 180}deg` }],
  }))
  const face = (side: 'Front' | 'Back', text: string, animatedStyle: typeof frontStyle) => (
    <Reanimated.View
      accessibilityElementsHidden={(side === 'Back') !== back}
      importantForAccessibility={(side === 'Back') === back ? 'auto' : 'no-hide-descendants'}
      onLayout={measure}
      pointerEvents="none"
      style={[styles.flashcard, { minHeight: height, backgroundColor: theme.elevated, borderColor: theme.separator }, animatedStyle]}
    >
      <Text style={[styles.face, { color: theme.secondary }]}>{side}</Text>
      <View style={styles.faceText}>
        <SafeMarkdown large={side === 'Front'} selectable={false}>{text}</SafeMarkdown>
      </View>
      <Text style={[styles.flipHint, { color: theme.secondary }]}>Tap to flip</Text>
    </Reanimated.View>
  )
  return (
    <AppPressable
      accessibilityHint={back ? 'Shows the front' : 'Shows the back'}
      accessibilityRole="button"
      // A ripple would show square over the rounded faces; the flip answers the tap.
      android_ripple={null}
      onPress={flip}
      style={({ pressed }) => [{ height }, pressed && styles.pressedCard]}
    >
      {face('Front', card.front, frontStyle)}
      {face('Back', card.back, backStyle)}
    </AppPressable>
  )
}

function RoundButton({ icon, label, onPress, disabled = false, color }: { icon: string; label: string; onPress: () => void; disabled?: boolean; color?: string }) {
  const theme = useAppTheme()
  return (
    <AppPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      // 48dp touch targets on Android.
      hitSlop={Platform.OS === 'android' ? 8 : 6}
      onPress={onPress}
      style={({ pressed }) => [styles.roundButton, { backgroundColor: theme.fillStrong }, disabled && styles.disabled, pressed && styles.pressed]}
    >
      <SymbolView name={icon as never} size={14} tintColor={color ?? theme.text} weight="semibold" />
    </AppPressable>
  )
}

/** Share the quiz as a `.quiz` file, or save it into My files. */
function QuizExportActions({ quiz }: { quiz: Quiz }) {
  const theme = useAppTheme()
  const queryClient = useQueryClient()
  const namespace = useFilesNamespace()
  const filesEnabled = useFilesEnabled()
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const share = () => {
    void shareQuiz(quiz).catch((error) => showAlert('Couldn’t share', filesErrorMessage(error)))
  }
  const save = () => {
    setSaving(true)
    void saveQuizToFiles(quiz, namespace, queryClient)
      .then(() => {
        setSaved(true)
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        if (Platform.OS === 'android') showSnackbar({ message: 'Saving to My files' })
        else AccessibilityInfo.announceForAccessibility('Saving to My files')
      })
      .catch((error) => showAlert('Couldn’t save to Files', filesErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  return (
    <View style={styles.headerActions}>
      <RoundButton icon="square.and.arrow.up" label="Share quiz" onPress={share} color={theme.secondary} />
      {namespace && filesEnabled ? (
        <RoundButton
          disabled={saving || saved}
          icon={saved ? 'checkmark' : 'folder.badge.plus'}
          label={saved ? 'Saved to Files' : 'Save to Files'}
          onPress={save}
          color={saved ? theme.green : theme.secondary}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { width: '100%', marginVertical: 4, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 6, minHeight: 48 },
  title: { flex: 1, fontSize: 15, fontWeight: '600' },
  headerActions: { flexDirection: 'row', gap: 8 },
  modes: { paddingHorizontal: 14, paddingBottom: 4 },
  body: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14, gap: 10 },
  counter: { fontSize: 12.5, fontWeight: '600' },
  options: { gap: 8 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5 },
  checkbox: { width: 19, height: 19, margin: 1.5, borderRadius: 5 },
  ticked: { alignItems: 'center', justifyContent: 'center' },
  missed: { borderStyle: 'dashed', borderWidth: 1, backgroundColor: 'transparent' },
  optionText: { flex: 1, minWidth: 0 },
  feedback: { borderRadius: 12, padding: 12, gap: 4 },
  feedbackLabel: { fontSize: 14, fontWeight: '600' },
  hint: { gap: 6 },
  hintTrigger: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  hintLabel: { fontSize: 14, fontWeight: '500' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 2 },
  dotsScroll: { flex: 1 },
  dots: { gap: DOT_GAP, paddingVertical: 2 },
  dot: { width: DOT_SIZE, height: DOT_SIZE, borderRadius: DOT_SIZE / 2, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  dotLabel: { fontSize: 12, fontWeight: '600' },
  pill: { borderRadius: 16, paddingHorizontal: 16, minHeight: 34, alignItems: 'center', justifyContent: 'center' },
  pillLabel: { fontSize: 14, fontWeight: '600' },
  results: { alignItems: 'center' },
  score: { fontSize: 34, fontWeight: '700', letterSpacing: -0.5, marginTop: 4 },
  scoreDetail: { fontSize: 14 },
  resultActions: { alignSelf: 'stretch', gap: 8, marginTop: 4 },
  flashcard: { position: 'absolute', top: 0, left: 0, right: 0, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 8, backfaceVisibility: 'hidden' },
  face: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase' },
  faceText: { flex: 1, justifyContent: 'center' },
  flipHint: { fontSize: 12, textAlign: 'center' },
  cardNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 18 },
  cardCount: { fontSize: 14, fontWeight: '500', minWidth: 56, textAlign: 'center' },
  roundButton: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  building: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, minHeight: 52 },
  buildingLabel: { fontSize: 15, fontWeight: '500' },
  dimmed: { opacity: 0.6 },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.6 },
  pressedCard: { opacity: 0.85 },
})
