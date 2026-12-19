package expo.modules.pulpoassistant.panel

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em

/**
 * Lightweight Markdown for assistant replies: headings, paragraphs, bullet/numbered lists, block
 * quotes, fenced code, rules, and inline bold / italic / strike / code / links. Unclosed markers
 * (common while streaming) render literally until they close.
 */
@Composable
internal fun MarkdownText(markdown: String, modifier: Modifier = Modifier) {
  val colors = MaterialTheme.colorScheme
  val styles = remember(colors) {
    InlineStyles(
      code = SpanStyle(
        fontFamily = FontFamily.Monospace,
        fontSize = 0.92.em,
        background = colors.surfaceContainerHighest,
      ),
      link = SpanStyle(color = colors.primary, textDecoration = TextDecoration.Underline),
    )
  }
  val blocks = remember(markdown) { parseMarkdownBlocks(markdown) }
  val body = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface)

  Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
    for (block in blocks) {
      when (block) {
        is MdBlock.Paragraph -> Text(
          text = remember(block, styles) { inlineMarkdown(block.text, styles) },
          style = body,
        )
        is MdBlock.Heading -> Text(
          text = remember(block, styles) { inlineMarkdown(block.text, styles) },
          style = when (block.level) {
            1 -> MaterialTheme.typography.titleLarge
            2 -> MaterialTheme.typography.titleMedium
            else -> MaterialTheme.typography.titleSmall
          }.copy(color = colors.onSurface, fontWeight = FontWeight.SemiBold),
          modifier = Modifier.padding(top = 4.dp),
        )
        is MdBlock.ListItem -> Row(Modifier.padding(start = (block.indent * 18).dp)) {
          Text(
            text = block.marker,
            style = body.copy(color = colors.onSurfaceVariant),
            modifier = Modifier.widthIn(min = 22.dp).padding(end = 6.dp),
          )
          Text(
            text = remember(block, styles) { inlineMarkdown(block.text, styles) },
            style = body,
            modifier = Modifier.weight(1f),
          )
        }
        is MdBlock.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
          Box(
            Modifier
              .width(3.dp)
              .fillMaxHeight()
              .background(colors.outlineVariant, RoundedCornerShape(2.dp)),
          )
          Spacer(Modifier.width(12.dp))
          Text(
            text = remember(block, styles) { inlineMarkdown(block.text, styles) },
            style = body.copy(color = colors.onSurfaceVariant),
          )
        }
        is MdBlock.Code -> Surface(
          color = colors.surfaceContainerHighest,
          shape = RoundedCornerShape(12.dp),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Text(
            text = block.text,
            style = MaterialTheme.typography.bodyMedium.copy(
              fontFamily = FontFamily.Monospace,
              color = colors.onSurface,
            ),
            softWrap = false,
            modifier = Modifier
              .horizontalScroll(rememberScrollState())
              .padding(12.dp),
          )
        }
        MdBlock.Rule -> HorizontalDivider(color = colors.outlineVariant)
      }
    }
  }
}

@Immutable
internal data class InlineStyles(val code: SpanStyle, val link: SpanStyle)

internal sealed interface MdBlock {
  data class Paragraph(val text: String) : MdBlock
  data class Heading(val level: Int, val text: String) : MdBlock
  data class ListItem(val marker: String, val indent: Int, val text: String) : MdBlock
  data class Quote(val text: String) : MdBlock
  data class Code(val text: String) : MdBlock
  data object Rule : MdBlock
}

private val HEADING = Regex("^(#{1,6})\\s+(.*?)\\s*#*\\s*$")
private val RULE = Regex("^(?:-{3,}|\\*{3,}|_{3,})$")
private val BULLET = Regex("^([ \\t]*)[-*+•]\\s+(.*)$")
private val ORDERED = Regex("^([ \\t]*)(\\d{1,3})[.)]\\s+(.*)$")
private val BULLET_MARKERS = arrayOf("•", "◦", "▪")

internal fun parseMarkdownBlocks(source: String): List<MdBlock> {
  val blocks = mutableListOf<MdBlock>()
  val lines = source.replace("\r\n", "\n").split('\n')
  val paragraph = StringBuilder()
  val quote = StringBuilder()

  fun flushParagraph() {
    if (paragraph.isNotBlank()) blocks += MdBlock.Paragraph(paragraph.toString().trim())
    paragraph.clear()
  }

  fun flushQuote() {
    if (quote.isNotBlank()) blocks += MdBlock.Quote(quote.toString().trim())
    quote.clear()
  }

  fun indentOf(prefix: String): Int {
    val width = prefix.fold(0) { acc, ch -> acc + if (ch == '\t') 4 else 1 }
    return (width / 2).coerceAtMost(3)
  }

  var i = 0
  while (i < lines.size) {
    val line = lines[i]
    val trimmed = line.trim()

    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      flushParagraph()
      flushQuote()
      val fence = trimmed.substring(0, 3)
      val code = StringBuilder()
      i++
      while (i < lines.size && !lines[i].trim().startsWith(fence)) {
        if (code.isNotEmpty()) code.append('\n')
        code.append(lines[i])
        i++
      }
      blocks += MdBlock.Code(code.toString().trimEnd())
      i++ // Skip the closing fence (or step past the end while streaming).
      continue
    }

    if (trimmed.startsWith(">")) {
      flushParagraph()
      if (quote.isNotEmpty()) quote.append('\n')
      quote.append(trimmed.removePrefix(">").trimStart())
      i++
      continue
    }
    flushQuote()

    if (trimmed.isEmpty()) {
      flushParagraph()
    } else if (
      paragraph.isEmpty() &&
      (trimmed[0] == '-' || trimmed[0] == '*' || trimmed[0] == '_') &&
      RULE.matches(trimmed.replace(" ", ""))
    ) {
      blocks += MdBlock.Rule
    } else {
      val firstChar = trimmed[0]
      val headingMatch = if (firstChar == '#') HEADING.matchEntire(trimmed) else null
      val bulletMatch = if (headingMatch == null && (firstChar == '-' || firstChar == '*' || firstChar == '+' || firstChar == '•')) {
        BULLET.matchEntire(line)
      } else {
        null
      }
      val orderedMatch = if (headingMatch == null && bulletMatch == null && firstChar in '0'..'9') {
        ORDERED.matchEntire(line)
      } else {
        null
      }
      when {
        headingMatch != null -> {
          flushParagraph()
          blocks += MdBlock.Heading(headingMatch.groupValues[1].length, headingMatch.groupValues[2])
        }
        bulletMatch != null -> {
          flushParagraph()
          val indent = indentOf(bulletMatch.groupValues[1])
          blocks += MdBlock.ListItem(BULLET_MARKERS[indent % BULLET_MARKERS.size], indent, bulletMatch.groupValues[2])
        }
        orderedMatch != null -> {
          flushParagraph()
          blocks += MdBlock.ListItem(
            "${orderedMatch.groupValues[2]}.",
            indentOf(orderedMatch.groupValues[1]),
            orderedMatch.groupValues[3],
          )
        }
        else -> {
          val last = blocks.lastOrNull()
          if (paragraph.isEmpty() && last is MdBlock.ListItem && line.firstOrNull()?.isWhitespace() == true) {
            // Indented continuation of the previous list item.
            blocks[blocks.lastIndex] = last.copy(text = last.text + "\n" + trimmed)
          } else {
            if (paragraph.isNotEmpty()) paragraph.append('\n')
            paragraph.append(trimmed)
          }
        }
      }
    }
    i++
  }
  flushParagraph()
  flushQuote()
  return blocks
}

private const val ESCAPABLE = "\\`*_{}[]()#+-.!~>|"
private val SAFE_LINK_SCHEMES = listOf("https://", "http://", "mailto:", "tel:", "geo:")

internal fun inlineMarkdown(text: String, styles: InlineStyles): AnnotatedString =
  buildAnnotatedString { appendInline(text, styles) }

private fun AnnotatedString.Builder.appendInline(s: String, styles: InlineStyles) {
  val plain = StringBuilder()
  fun flushPlain() {
    if (plain.isNotEmpty()) {
      append(plain.toString())
      plain.clear()
    }
  }

  var noClosingBacktick = false
  var noClosingDoubleAsterisk = false
  var noClosingDoubleUnderscore = false
  var noClosingStrikethrough = false
  var noClosingAsterisk = false
  var noClosingUnderscore = false
  var noClosingLink = false

  var i = 0
  while (i < s.length) {
    val c = s[i]

    if (c == '\\' && i + 1 < s.length && s[i + 1] in ESCAPABLE) {
      plain.append(s[i + 1])
      i += 2
      continue
    }

    if (c == '`' && !noClosingBacktick) {
      val end = s.indexOf('`', i + 1)
      if (end > i + 1) {
        flushPlain()
        withStyle(styles.code) { append(s.substring(i + 1, end)) }
        i = end + 1
        continue
      } else if (end == -1) {
        noClosingBacktick = true
      }
    }

    if ((c == '*' || c == '_' || c == '~') && i + 1 < s.length && s[i + 1] == c) {
      val noClosing = when (c) {
        '*' -> noClosingDoubleAsterisk
        '_' -> noClosingDoubleUnderscore
        else -> noClosingStrikethrough
      }
      val openOk = i + 2 < s.length && !s[i + 2].isWhitespace()
      val boundaryOk = c != '_' || (i == 0 || !s[i - 1].isLetterOrDigit())
      if (!noClosing && openOk && boundaryOk) {
        val delimiter = when (c) {
          '*' -> "**"
          '_' -> "__"
          else -> "~~"
        }
        val end = s.indexOf(delimiter, i + 2)
        if (end == -1) {
          when (c) {
            '*' -> noClosingDoubleAsterisk = true
            '_' -> noClosingDoubleUnderscore = true
            else -> noClosingStrikethrough = true
          }
        } else if (end > i + 2 && !s[end - 1].isWhitespace()) {
          flushPlain()
          val style = if (c == '~') {
            SpanStyle(textDecoration = TextDecoration.LineThrough)
          } else {
            SpanStyle(fontWeight = FontWeight.SemiBold)
          }
          withStyle(style) { appendInline(s.substring(i + 2, end), styles) }
          i = end + 2
          continue
        }
      }
    }

    if ((c == '*' || c == '_') && i + 1 < s.length && !s[i + 1].isWhitespace() && s[i + 1] != c) {
      val noClosing = if (c == '*') noClosingAsterisk else noClosingUnderscore
      val boundaryOk = c == '*' || i == 0 || !s[i - 1].isLetterOrDigit()
      if (!noClosing && boundaryOk) {
        var j = i + 1
        var end = -1
        while (j < s.length) {
          if (s[j] == c && !s[j - 1].isWhitespace() &&
            (j + 1 >= s.length || s[j + 1] != c) &&
            (c == '*' || j + 1 >= s.length || !s[j + 1].isLetterOrDigit())
          ) {
            end = j
            break
          }
          j++
        }
        if (end > i + 1) {
          flushPlain()
          withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { appendInline(s.substring(i + 1, end), styles) }
          i = end + 1
          continue
        } else if (end == -1) {
          if (c == '*') noClosingAsterisk = true else noClosingUnderscore = true
        }
      }
    }

    if (c == '[' && !noClosingLink) {
      val close = s.indexOf("](", i + 1)
      val urlEnd = if (close > i) s.indexOf(')', close + 2) else -1
      if (close > i && urlEnd > close + 2) {
        val label = s.substring(i + 1, close)
        val url = s.substring(close + 2, urlEnd).trim().substringBefore(' ').removeSurrounding("<", ">")
        flushPlain()
        if (isSafeLink(url)) {
          withLink(LinkAnnotation.Url(url, TextLinkStyles(styles.link))) { appendInline(label, styles) }
        } else {
          appendInline(label, styles)
        }
        i = urlEnd + 1
        continue
      } else if (close == -1 || urlEnd == -1) {
        noClosingLink = true
      }
    }

    if ((c == 'h' || c == 'H') && (i == 0 || s[i - 1].isWhitespace() || s[i - 1] == '(') &&
      (s.startsWith("https://", i, ignoreCase = true) || s.startsWith("http://", i, ignoreCase = true))
    ) {
      var end = i
      while (end < s.length && !s[end].isWhitespace()) end++
      while (end > i && s[end - 1] in ".,;:!?)\"'") end--
      val url = s.substring(i, end)
      if (url.length > 8) {
        flushPlain()
        withLink(LinkAnnotation.Url(url, TextLinkStyles(styles.link))) { append(url) }
        i = end
        continue
      }
    }

    plain.append(c)
    i++
  }
  flushPlain()
}

private fun isSafeLink(url: String): Boolean = SAFE_LINK_SCHEMES.any { url.startsWith(it, ignoreCase = true) }
