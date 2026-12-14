import { memo, useMemo } from 'react'
import type { TextStyle, ViewStyle } from 'react-native'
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
  const parts = useMemo(() => assistantMarkdownParts(children, streaming), [children, streaming])
  const lastMarkdown = parts.findLastIndex((part) => part.kind === 'markdown')
  return <>{parts.map((part, index) => {
    if (part.kind === 'calculating') return <SafeMarkdown key={index}>Building calculator…</SafeMarkdown>
    if (part.kind === 'calculator') return <CalculatorCard key={`calculator:${index}:${part.source}`} calculator={part.calculator} />
    if (part.kind === 'building') return <QuizBuildingCard key={`quiz:${index}`} />
    if (part.kind === 'quiz') return <QuizCard key={`quiz:${index}`} progressKey={part.source} quiz={part.quiz} />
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
