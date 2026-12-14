import { memo, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { Platform, StyleSheet, View, type TextStyle, type ViewStyle } from 'react-native'
import { CodeBlockCard } from '../../components/CodeBlockCard'
import { SafeMarkdown } from '../../components/SafeMarkdown'
import { streamingMarkdownBlocks } from '../../components/streamingMarkdown'
import { CalculatorCard } from '../calculator/CalculatorCard'
import { assistantMarkdownParts } from './parts'
import { QuizBuildingCard, QuizCard } from './QuizCard'

/** How long a finished reply's blocks stay up while its merged view, drawn off the main thread, catches up. */
const MERGE_HANDOFF_MS = 300

/**
 * Android: Markdown that may still be streaming. Each update would otherwise re-measure and redraw
 * the whole text, so while it streams every finished block is a view of its own that updates leave
 * alone, and only the last block changes. Once it ends the blocks merge into one view, where a
 * selection can run across them. That view draws its text in the background, so it mounts unseen
 * under the blocks and takes their place a moment later, rather than showing blank text for a frame.
 */
function StreamingBlocks({ children, streaming = false, tightenLeadingHeading = false, ...props }: ComponentProps<typeof SafeMarkdown>) {
  const streamingBlocks = useMemo(() => streaming ? streamingMarkdownBlocks(children) : undefined, [children, streaming])
  const split = Boolean(streamingBlocks && streamingBlocks.length > 1)
  // `pending` runs from the end of a reply that streamed as several blocks until its merged view has
  // drawn. A reply that has split keeps its merged view under its own key; one that never did keeps
  // the first block's view throughout.
  const [phase, setPhase] = useState({ streaming, split, everSplit: split, pending: false })
  if (phase.streaming !== streaming || phase.split !== split) {
    setPhase({ streaming, split, everSplit: phase.everSplit || split, pending: !streaming && phase.streaming && phase.split })
  }
  const pending = phase.pending && !streaming
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setPhase((current) => ({ ...current, pending: false })), MERGE_HANDOFF_MS)
    return () => clearTimeout(timer)
  }, [pending])
  const finishedBlocks = useMemo(() => pending ? streamingMarkdownBlocks(children) : undefined, [children, pending])
  const blocks = split ? streamingBlocks : finishedBlocks
  const covered = Boolean(finishedBlocks && finishedBlocks.length > 1)
  // One list, so React matches the first block and the merged view by key across the switch.
  const views = blocks && blocks.length > 1
    ? blocks.map((block, index) => {
      const last = index === blocks.length - 1
      return <SafeMarkdown {...props} key={block.offset} streaming={streaming && last} trailingMargin={!last} tightenLeadingHeading={tightenLeadingHeading && index === 0}>{block.text}</SafeMarkdown>
    })
    : []
  if (!split) {
    views.push(<SafeMarkdown
      {...props}
      key={phase.everSplit || pending ? 'merged' : 0}
      containerStyle={covered ? { ...props.containerStyle, ...styles.pending } : props.containerStyle}
      streaming={streaming}
      tightenLeadingHeading={tightenLeadingHeading}
    >{children}</SafeMarkdown>)
  }
  return <View style={styles.blocks}>
    {views}
  </View>
}

/** A reply's Markdown, with interactive blocks as interactive cards. */
export const AssistantMarkdown = memo(function AssistantMarkdown({ children, streaming = false, selectable, onLinkPress, containerStyle, tightenLeadingHeading = false }: {
  children: string
  onLinkPress?: (url: string) => boolean
  streaming?: boolean
  selectable?: boolean
  containerStyle?: ViewStyle | TextStyle
  tightenLeadingHeading?: boolean
}) {
  // Android draws fenced code as cards with a Copy button; iOS keeps it in the native Markdown.
  const parts = useMemo(() => assistantMarkdownParts(children, streaming, { codeBlocks: Platform.OS === 'android' }), [children, streaming])
  const lastMarkdown = parts.findLastIndex((part) => part.kind === 'markdown')
  const Markdown = Platform.OS === 'android' ? StreamingBlocks : SafeMarkdown
  return <>{parts.map((part, index) => {
    if (part.kind === 'calculating') return <SafeMarkdown key={index}>Building calculator…</SafeMarkdown>
    if (part.kind === 'calculator') return <CalculatorCard key={`calculator:${index}:${part.source}`} calculator={part.calculator} />
    if (part.kind === 'building') return <QuizBuildingCard key={`quiz:${index}`} />
    if (part.kind === 'quiz') return <QuizCard key={`quiz:${index}`} progressKey={part.source} quiz={part.quiz} />
    if (part.kind === 'code') return <CodeBlockCard key={`code:${index}`} code={part.code} language={part.language} selectable={selectable} streaming={streaming && index === parts.length - 1} />
    return <Markdown
      containerStyle={containerStyle}
      key={`markdown:${index}`}
      selectable={selectable}
      onLinkPress={onLinkPress}
      streaming={streaming && index === lastMarkdown}
      tightenLeadingHeading={tightenLeadingHeading && index === 0}
    >{part.text}</Markdown>
  })}</>
})

const styles = StyleSheet.create({
  blocks: { alignSelf: 'stretch', minWidth: 0 },
  // Laid out and drawn under the blocks, but not seen or touched until it replaces them.
  pending: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0, pointerEvents: 'none' },
})
