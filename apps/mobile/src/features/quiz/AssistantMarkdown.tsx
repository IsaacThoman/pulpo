import { memo, useMemo, type ComponentProps } from 'react'
import { Platform, StyleSheet, View, type TextStyle, type ViewStyle } from 'react-native'
import { CodeBlockCard } from '../../components/CodeBlockCard'
import { SafeMarkdown } from '../../components/SafeMarkdown'
import { streamingMarkdownBlocks } from '../../components/streamingMarkdown'
import { CalculatorCard } from '../calculator/CalculatorCard'
import { assistantMarkdownParts } from './parts'
import { QuizBuildingCard, QuizCard } from './QuizCard'

/**
 * Android: Markdown that may still be streaming. Each update would otherwise re-measure and redraw
 * the whole text, so while it streams every finished block is a view of its own that updates leave
 * alone, and only the last block changes. Once it ends the blocks merge back into one view, where
 * a selection can run across them; the first block's view becomes that view.
 */
function StreamingBlocks({ children, streaming = false, tightenLeadingHeading = false, ...props }: ComponentProps<typeof SafeMarkdown>) {
  const blocks = useMemo(() => streaming ? streamingMarkdownBlocks(children) : undefined, [children, streaming])
  return <View style={styles.blocks}>
    {blocks && blocks.length > 1
      ? blocks.map((block, index) => {
        const last = index === blocks.length - 1
        return <SafeMarkdown {...props} key={block.offset} streaming={last} trailingMargin={!last} tightenLeadingHeading={tightenLeadingHeading && index === 0}>{block.text}</SafeMarkdown>
      })
      : <SafeMarkdown {...props} key={0} streaming={streaming} tightenLeadingHeading={tightenLeadingHeading}>{children}</SafeMarkdown>}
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
})
