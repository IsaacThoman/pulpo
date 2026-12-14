import { memo, useMemo } from 'react'
import { Platform, type TextStyle, type ViewStyle } from 'react-native'
import { CodeBlockCard } from '../../components/CodeBlockCard'
import { SafeMarkdown } from '../../components/SafeMarkdown'
import { CalculatorCard } from '../calculator/CalculatorCard'
import { assistantMarkdownParts } from './parts'
import { QuizBuildingCard, QuizCard } from './QuizCard'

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
  return <>{parts.map((part, index) => {
    if (part.kind === 'calculating') return <SafeMarkdown key={index}>Building calculator…</SafeMarkdown>
    if (part.kind === 'calculator') return <CalculatorCard key={`calculator:${index}:${part.source}`} calculator={part.calculator} />
    if (part.kind === 'building') return <QuizBuildingCard key={`quiz:${index}`} />
    if (part.kind === 'quiz') return <QuizCard key={`quiz:${index}`} progressKey={part.source} quiz={part.quiz} />
    if (part.kind === 'code') return <CodeBlockCard key={`code:${index}`} code={part.code} language={part.language} selectable={selectable} />
    return <SafeMarkdown
      containerStyle={containerStyle}
      key={`markdown:${index}`}
      selectable={selectable}
      onLinkPress={onLinkPress}
      streaming={streaming && index === lastMarkdown}
      tightenLeadingHeading={tightenLeadingHeading && index === 0}
    >{part.text}</SafeMarkdown>
  })}</>
})
