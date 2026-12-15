import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  LAUNCHER_SHORTCUTS,
  OPENABLE_MIME_TYPES,
  applyPulpoAlertDialogTheme,
  applyPulpoAndroidManifest,
  claimMathScrollGestures,
  claimTableScrollGestures,
  keepListItemCodeFont,
  keepTapsFromFocusingText,
  unclipDropdownMenu,
  writeLauncherShortcutResources,
  writeSplashBackgroundResources,
} = require('./with-pulpo-android.js')
const { ASSIST_ACTIVITY_CONFIG_CHANGES } = require('./with-pulpo-assistant.js')
// Expo UI 57's android/src/main/java/expo/modules/ui/menu/DropdownMenu.kt
const original = `import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.MenuDefaults
import androidx.compose.runtime.Composable
import expo.modules.kotlin.views.FunctionalComposableScope
import expo.modules.ui.UIComposableScope
import expo.modules.ui.ModifierRegistry
import expo.modules.ui.composeOrNull
import expo.modules.ui.findChildSlotView
import expo.modules.ui.isSlotView

@Composable
fun FunctionalComposableScope.DropdownMenuContent(
  props: DropdownMenuProps,
  onDismissRequest: () -> Unit
) {
  val itemsSlotView = findChildSlotView(view, "items")

  Box(modifier = ModifierRegistry.applyModifiers(props.modifiers, appContext, composableScope, globalEventDispatcher)) {
    // Trigger - non-items children
    Children(UIComposableScope(), filter = { !isSlotView(it) })

    DropdownMenu(
      containerColor = props.color?.composeOrNull ?: MenuDefaults.containerColor,
      expanded = props.expanded,
      onDismissRequest = onDismissRequest
    ) {`

describe('Android Expo UI dropdown menu prebuild patch', () => {
  it('measures menus against the full window so they open beside their anchor', () => {
    const source = unclipDropdownMenu(original)
    expect(source).toContain('import androidx.compose.ui.window.PopupProperties\n')
    expect(source).toContain('onDismissRequest = onDismissRequest,\n      properties = PopupProperties(')
    expect(source).toContain('focusable = true')
    expect(source).toContain('clippingEnabled = false')
    expect(unclipDropdownMenu(source)).toBe(source)
  })

  it('fails loudly when Expo UI changes the patched call', () => {
    expect(() => unclipDropdownMenu('DropdownMenu(expanded = props.expanded)')).toThrow(/update withPulpoAndroid/)
  })
})

// Excerpt of react-native-enriched-markdown 0.7's MathContainerView.kt
const mathContainer = `import android.content.Context
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import kotlin.math.ceil

class MathContainerView(
  context: Context,
  styleConfig: StyleConfig,
) : FrameLayout(context),
  BlockSegmentView {
  private val mathStyle: MathStyle = styleConfig.mathStyle
  private val scrollView = HorizontalScrollView(context)
  private var cachedLatex: String = ""
}
`

describe('Android display math scroll prebuild patch', () => {
  it('lets overflowing math claim a sideways drag past the touch slop, not the touch down', () => {
    const source = claimMathScrollGestures(mathContainer)
    expect(source).toContain('private val scrollView: HorizontalScrollView = MathScrollView(context)')
    expect(source).toContain('import android.view.MotionEvent\nimport android.view.View\nimport android.view.ViewConfiguration\n')
    expect(source).toContain('import kotlin.math.abs\nimport kotlin.math.ceil\n')
    const scrollView = source.slice(source.indexOf('private class MathScrollView('))
    const down = scrollView.slice(scrollView.indexOf('MotionEvent.ACTION_DOWN ->'), scrollView.indexOf('MotionEvent.ACTION_MOVE ->'))
    expect(down).not.toContain('requestDisallowInterceptTouchEvent')
    expect(scrollView).toContain('if (dx > touchSlop || dy > touchSlop) {')
    expect(scrollView).toContain('claimed = dx > dy\n          if (claimed) parent?.requestDisallowInterceptTouchEvent(true)')
    expect(scrollView).not.toContain('requestDisallowInterceptTouchEvent(false)')
    expect(claimMathScrollGestures(source)).toBe(source)
  })

  it('replaces the touch-down claim an earlier prebuild left in place', () => {
    const earlier = `${mathContainer.replace('import android.view.View\n', 'import android.view.MotionEvent\nimport android.view.View\nimport android.view.ViewConfiguration\n')
      .replace('import kotlin.math.ceil\n', 'import kotlin.math.abs\nimport kotlin.math.ceil\n')
      .replace('  private val scrollView = HorizontalScrollView(context)\n', '  private val scrollView: HorizontalScrollView = MathScrollView(context)\n')}
private class MathScrollView(
  context: Context,
) : HorizontalScrollView(context) {
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (claimed) parent?.requestDisallowInterceptTouchEvent(true)
    return super.dispatchTouchEvent(event)
  }
}
`
    expect(claimMathScrollGestures(earlier)).toBe(claimMathScrollGestures(mathContainer))
  })

  it('fails loudly when the math container changes', () => {
    expect(() => claimMathScrollGestures('class MathContainerView')).toThrow(/update withPulpoAndroid/)
  })
})

// Excerpt of react-native-enriched-markdown 0.7's TableContainerView.kt
const tableContainer = `import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import kotlin.math.ceil
import kotlin.math.max

class TableContainerView(
  context: Context,
  private val styleConfig: StyleConfig,
) : FrameLayout(context),
  BlockSegmentView {
  private val scrollView =
    HorizontalScrollView(context).apply {
      isHorizontalScrollBarEnabled = true
      addView(GridContainerView(context))
    }
  private val gridContainer get() = scrollView.getChildAt(0) as GridContainerView
}
`

describe('Android table scroll prebuild patch', () => {
  it('lets a wide table claim a sideways drag past the touch slop, and keeps it when a cell hands touches back', () => {
    const source = claimTableScrollGestures(tableContainer)
    expect(source).toContain('private val scrollView: HorizontalScrollView =\n    TableScrollView(context).apply {\n')
    expect(source).toContain('import android.view.View\nimport android.view.ViewConfiguration\nimport android.widget.FrameLayout\n')
    expect(source).toContain('import kotlin.math.abs\nimport kotlin.math.ceil\n')
    const scrollView = source.slice(source.indexOf('private class TableScrollView('))
    const down = scrollView.slice(scrollView.indexOf('MotionEvent.ACTION_DOWN ->'), scrollView.indexOf('MotionEvent.ACTION_MOVE ->'))
    expect(down).not.toContain('requestDisallowInterceptTouchEvent')
    expect(scrollView).toContain('claimed = dx > dy')
    expect(scrollView).toContain('val handled = super.dispatchTouchEvent(event)\n    if (claimed) parent?.requestDisallowInterceptTouchEvent(true)\n    return handled')
    expect(claimTableScrollGestures(source)).toBe(source)
  })

  it('replaces the table scroll view an earlier prebuild appended', () => {
    const current = claimTableScrollGestures(tableContainer)
    const earlier = current.replace(/\nprivate class TableScrollView\([\s\S]*$/, '\nprivate class TableScrollView(\n  context: Context,\n) : HorizontalScrollView(context)\n')
    expect(claimTableScrollGestures(earlier)).toBe(current)
  })

  it('fails loudly when the table container changes', () => {
    expect(() => claimTableScrollGestures('class TableContainerView')).toThrow(/update withPulpoAndroid/)
  })
})

// Excerpt of react-native-enriched-markdown 0.7's AccessibleMarkdownTextView.kt
const markdownTextView = `import android.content.Context
import android.graphics.Rect
import android.util.AttributeSet
import android.view.KeyEvent
import android.view.MotionEvent
import androidx.appcompat.widget.AppCompatTextView

abstract class AccessibleMarkdownTextView
  @JvmOverloads
  constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
  ) : AppCompatTextView(context, attrs, defStyleAttr) {
    val accessibilityHelper = MarkdownAccessibilityHelper(this)

    override fun onFocusChanged(
      gainFocus: Boolean,
      direction: Int,
      previouslyFocusedRect: Rect?,
    ) {
      super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
    }
  }
`

describe('Android markdown text tap focus prebuild patch', () => {
  it('refuses focus while a tap without a selection ends, and only then', () => {
    const source = keepTapsFromFocusingText(markdownTextView)
    expect(source).toContain('tapEnding = event.actionMasked == MotionEvent.ACTION_UP && !hasSelection()')
    expect(source).toContain('): Boolean = !tapEnding && super.requestFocus(direction, previouslyFocusedRect)')
    expect(source).toContain('      } finally {\n        tapEnding = false\n      }')
    expect(source.indexOf('override fun requestFocus(')).toBeLessThan(source.indexOf('override fun onFocusChanged('))
    expect(keepTapsFromFocusingText(source)).toBe(source)
  })

  it('fails loudly when the text view changes', () => {
    expect(() => keepTapsFromFocusingText('abstract class AccessibleMarkdownTextView')).toThrow(/update withPulpoAndroid/)
    expect(() => keepTapsFromFocusingText(markdownTextView.replace('    override fun onFocusChanged(', '    override fun onTouchEvent(event: MotionEvent): Boolean = true\n\n    override fun onFocusChanged('))).toThrow(/update withPulpoAndroid/)
  })
})

// Excerpt of react-native-enriched-markdown 0.7's ListItemRenderer.kt
const listItemRenderer = `import com.swmansion.enriched.markdown.parser.MarkdownASTNode
import com.swmansion.enriched.markdown.spans.BaseListSpan
import com.swmansion.enriched.markdown.spans.OrderedListSpan

class ListItemRenderer {
  fun render() {
    builder.setSpan(span, start, itemEnd, SPAN_FLAGS_EXCLUSIVE_EXCLUSIVE)

    if (isTask && isChecked) {
      applyCheckedDecorations(builder, start, itemEnd, depth)
    }
  }
}
`

describe('Android list item code font prebuild patch', () => {
  it('re-adds inline code spans after the list item span, so code keeps its font', () => {
    const source = keepListItemCodeFont(listItemRenderer)
    expect(source).toContain('import com.swmansion.enriched.markdown.spans.BaseListSpan\nimport com.swmansion.enriched.markdown.spans.CodeSpan\n')
    const itemSpan = source.indexOf('builder.setSpan(span, start, itemEnd')
    const codeSpans = source.indexOf('for (code in builder.getSpans(start, itemEnd, CodeSpan::class.java))')
    expect(itemSpan).toBeGreaterThan(-1)
    expect(codeSpans).toBeGreaterThan(itemSpan)
    expect(source).toContain('builder.removeSpan(code)\n      builder.setSpan(code, codeStart, codeEnd, codeFlags)')
    expect(keepListItemCodeFont(source)).toBe(source)
  })

  it('fails loudly when the list item renderer changes', () => {
    expect(() => keepListItemCodeFont('class ListItemRenderer')).toThrow(/update withPulpoAndroid/)
  })
})

type ManifestEntry = { $: Record<string, string> }
type IntentFilter = { action: ManifestEntry[]; category: ManifestEntry[]; data?: ManifestEntry[] }

function createManifest() {
  return {
    manifest: {
      application: [{
        $: { 'android:name': '.MainApplication' },
        activity: [{
          // The Expo template's main activity.
          $: { 'android:name': '.MainActivity', 'android:launchMode': 'singleTask', 'android:configChanges': 'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize|assetsPaths' },
          'intent-filter': [{
            action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
            category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
          }],
        }],
      }],
    },
  }
}

describe('Android main activity manifest', () => {
  const mainActivity = (manifest: ReturnType<typeof createManifest>) => manifest.manifest.application[0]!.activity[0]! as {
    $: Record<string, string>
    'intent-filter': IntentFilter[]
    'meta-data'?: ManifestEntry[]
  }
  const filtersFor = (manifest: ReturnType<typeof createManifest>, action: string) => mainActivity(manifest)['intent-filter']
    .filter((filter) => filter.action.some((entry) => entry.$['android:name'] === action))

  it('keeps the activity through font and window changes without dropping what Expo declares', () => {
    const changes = mainActivity(applyPulpoAndroidManifest(createManifest())).$['android:configChanges']!.split('|')
    const restarts = ['density', 'locale', 'layoutDirection']
    expect(changes).toEqual(expect.arrayContaining(ASSIST_ACTIVITY_CONFIG_CHANGES.split('|').filter((change: string) => !restarts.includes(change))))
    expect(changes).toEqual(expect.arrayContaining(['fontScale', 'orientation', 'screenSize', 'smallestScreenSize', 'screenLayout', 'uiMode', 'assetsPaths']))
    expect(new Set(changes).size).toBe(changes.length)
  })

  it('restarts the activity for display size, language and layout direction changes, which React Native reads only at start', () => {
    const manifest = createManifest()
    mainActivity(manifest).$['android:configChanges'] += '|density|locale|layoutDirection'
    const changes = mainActivity(applyPulpoAndroidManifest(manifest)).$['android:configChanges']!.split('|')
    expect(changes).not.toContain('density')
    expect(changes).not.toContain('locale')
    expect(changes).not.toContain('layoutDirection')
  })

  it('makes Pulpo a share target for anything and an "Open with" choice for documents', () => {
    const manifest = applyPulpoAndroidManifest(createManifest())
    for (const action of ['android.intent.action.SEND', 'android.intent.action.SEND_MULTIPLE']) {
      const [filter, ...rest] = filtersFor(manifest, action)
      expect(rest).toEqual([])
      expect(filter!.category).toEqual([{ $: { 'android:name': 'android.intent.category.DEFAULT' } }])
      expect(filter!.data).toEqual([{ $: { 'android:mimeType': '*/*' } }])
    }
    const [open] = filtersFor(manifest, 'android.intent.action.VIEW')
    // Not browsable, and content only: a web page or a file path cannot reach the importer.
    expect(open!.category).toEqual([{ $: { 'android:name': 'android.intent.category.DEFAULT' } }])
    expect(open!.data!.filter((entry) => entry.$['android:scheme'])).toEqual([{ $: { 'android:scheme': 'content' } }])
    expect(open!.data!.flatMap((entry) => entry.$['android:mimeType'] ?? [])).toEqual(OPENABLE_MIME_TYPES)
    expect(OPENABLE_MIME_TYPES).toEqual(expect.arrayContaining(['application/pdf', 'image/*', 'text/plain']))
    expect(OPENABLE_MIME_TYPES).not.toContain('*/*')
    // A plain open still goes straight to the one viewer installed, Pulpo's own attachments included.
    expect((open as IntentFilter & { $?: Record<string, string> }).$).toEqual({ 'android:priority': '-1' })
  })

  it('publishes the launcher shortcuts on the launcher activity', () => {
    const activity = mainActivity(applyPulpoAndroidManifest(createManifest()))
    expect(activity['meta-data']).toEqual([{ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/pulpo_shortcuts' } }])
    expect(activity.$['android:launchMode']).toBe('singleTask')
  })

  it('changes nothing when prebuild runs again', () => {
    const once = applyPulpoAndroidManifest(createManifest())
    expect(applyPulpoAndroidManifest(structuredClone(once))).toEqual(once)
  })

  it('updates the filters an earlier prebuild left in place', () => {
    const earlier = applyPulpoAndroidManifest(createManifest())
    const stale = mainActivity(earlier)['intent-filter'].find((filter) => filter.action[0]!.$['android:name'] === 'android.intent.action.VIEW') as IntentFilter & { $?: Record<string, string> }
    delete stale.$
    expect(applyPulpoAndroidManifest(earlier)).toEqual(applyPulpoAndroidManifest(createManifest()))
  })
})

describe('Android alert dialog theme', () => {
  type Style = { $: { name: string; parent?: string }; item: { $: { name: string }; _: string }[] }
  const styles = () => ({ resources: { style: [{
    $: { name: 'AppTheme', parent: 'Theme.AppCompat.DayNight.NoActionBar' },
    item: [{ $: { name: 'colorPrimary' }, _: '@color/colorPrimary' }],
  }] as Style[] } })
  const items = (xml: ReturnType<typeof styles>, name: string) => Object.fromEntries(
    xml.resources.style.find((style) => style.$.name === name)!.item.map((item) => [item.$.name, item._]),
  )

  it('gives platform alert dialogs the app’s primary color, Material corners and sentence-case buttons', () => {
    const xml = applyPulpoAlertDialogTheme(styles())
    expect(items(xml, 'AppTheme')).toEqual({ colorPrimary: '@color/colorPrimary', alertDialogTheme: '@style/PulpoAlertDialog' })
    const dialog = items(xml, 'PulpoAlertDialog')
    expect(dialog.colorAccent).toBe('@color/pulpo_primary')
    expect(dialog.colorPrimary).toBe('@color/pulpo_primary')
    expect(dialog['android:windowBackground']).toBe('@drawable/pulpo_alert_dialog_background')
    expect(dialog.buttonBarPositiveButtonStyle).toBe('@style/PulpoAlertDialogButton')
    expect(items(xml, 'PulpoAlertDialogButton').textAllCaps).toBe('false')
    expect(items(xml, 'PulpoAlertDialogTitle')['android:textSize']).toBe('24sp')
  })

  it('changes nothing when prebuild runs again', () => {
    const once = applyPulpoAlertDialogTheme(styles())
    expect(applyPulpoAlertDialogTheme(structuredClone(once))).toEqual(once)
  })
})

describe('Android launcher shortcut resources', () => {
  const directories: string[] = []
  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })))
  })
  async function write() {
    const res = await fs.mkdtemp(path.join(os.tmpdir(), 'pulpo-shortcuts-'))
    directories.push(res)
    await writeLauncherShortcutResources(path.join(import.meta.dirname, '..'), res, 'com.example.pulpo', '#F1F6EF')
    return (file: string) => fs.readFile(path.join(res, file), 'utf8')
  }

  it('offers New chat, Temporary chat and Ask Pulpo through activities that exist', async () => {
    const read = await write()
    const shortcuts = await read('xml/pulpo_shortcuts.xml')
    expect([...shortcuts.matchAll(/android:shortcutId="([^"]+)"/g)].map((match) => match[1])).toEqual(['new_chat', 'temporary_chat', 'ask'])
    expect(shortcuts.match(/android:targetPackage="com\.example\.pulpo"/g)).toHaveLength(3)
    expect(shortcuts).toContain('android:data="pulpo://shortcuts?action=new-chat"')
    expect(shortcuts).toContain('android:data="pulpo://shortcuts?action=temporary-chat"')
    // The chat shortcuts go through the module's own activity, so a running app is not torn down.
    const trampoline = await fs.readFile(path.join(import.meta.dirname, '../modules/pulpo-shortcuts/android/src/main/AndroidManifest.xml'), 'utf8')
    expect(trampoline).toContain('android:name="expo.modules.pulposhortcuts.PulpoShortcutActivity"')
    expect(trampoline).toContain('android:taskAffinity=""')
    const assistant = await fs.readFile(path.join(import.meta.dirname, 'with-pulpo-assistant.js'), 'utf8')
    expect(assistant).toContain("'android:name': 'expo.modules.pulpoassistant.PulpoAssistActivity'")
    expect(assistant).toContain("'android:name': 'android.intent.action.VOICE_ASSIST'")
    expect(shortcuts).toContain('android:targetClass="expo.modules.pulpoassistant.PulpoAssistActivity"')
  })

  it('labels every shortcut within the launcher’s limits', async () => {
    const values = await (await write())('values/pulpo_shortcuts.xml')
    for (const shortcut of LAUNCHER_SHORTCUTS as Array<{ id: string; shortLabel: string; longLabel: string }>) {
      expect(shortcut.shortLabel.length).toBeLessThanOrEqual(10)
      expect(shortcut.longLabel.length).toBeLessThanOrEqual(25)
      expect(values).toContain(`<string name="pulpo_shortcut_${shortcut.id}_short">${shortcut.shortLabel}</string>`)
      expect(values).toContain(`<string name="pulpo_shortcut_${shortcut.id}_long">${shortcut.longLabel}</string>`)
    }
    expect(values).toContain('<color name="pulpo_shortcut_background">#F1F6EF</color>')
  })

  it('draws each icon from the app’s Material glyph, adaptive where the launcher supports it', async () => {
    const read = await write()
    for (const { id } of LAUNCHER_SHORTCUTS as Array<{ id: string }>) {
      const adaptive = await read(`drawable-anydpi-v26/pulpo_shortcut_${id}.xml`)
      expect(adaptive).toContain(`<foreground android:drawable="@drawable/pulpo_shortcut_${id}_foreground" />`)
      expect(adaptive).toContain('<background android:drawable="@color/pulpo_shortcut_background" />')
      expect(await read(`drawable/pulpo_shortcut_${id}.xml`)).toContain('android:viewportWidth="48"')
    }
    // edit_square is drawn on a 960 grid, the ghost on a 24 one: both land 36 units wide, centred in 108.
    expect(await read('drawable/pulpo_shortcut_new_chat_foreground.xml')).toContain('<group android:translateX="36" android:translateY="36" android:scaleX="0.0375" android:scaleY="0.0375">')
    expect(await read('drawable/pulpo_shortcut_temporary_chat_foreground.xml')).toContain('<group android:translateX="36" android:translateY="36" android:scaleX="1.5" android:scaleY="1.5">')
    expect(await read('drawable/pulpo_shortcut_ask_foreground.xml')).toMatch(/android:pathData="M12,14a3,3/)
  })

  it('refuses to write shortcuts that target no app', async () => {
    await expect(writeLauncherShortcutResources(path.join(import.meta.dirname, '..'), os.tmpdir(), undefined, '#FFFFFF')).rejects.toThrow(/android\.package/)
  })
})

describe('Android splash background', () => {
  it('draws the Android 12+ splash on the dynamic surface, in light and dark', async () => {
    const res = await fs.mkdtemp(path.join(os.tmpdir(), 'pulpo-splash-'))
    try {
      await writeSplashBackgroundResources(res)
      for (const qualifier of ['values-v31', 'values-night-v31']) {
        expect(await fs.readFile(path.join(res, qualifier, 'pulpo_splash.xml'), 'utf8')).toContain('<color name="splashscreen_background">@color/pulpo_surface</color>')
      }
      await expect(fs.access(path.join(res, 'values', 'pulpo_splash.xml'))).rejects.toThrow()
    } finally {
      await fs.rm(res, { recursive: true, force: true })
    }
  })
})
