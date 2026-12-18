const { AndroidConfig, withAndroidManifest, withAndroidStyles, withDangerousMod, withMainApplication } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ASSIST_ACTIVITY_CONFIG_CHANGES } = require('./with-pulpo-assistant');

// Compose positions a popup anchor in window coordinates but, while clipping is
// enabled, checks it against the visible display frame, which excludes the
// status bar in an edge-to-edge activity. Material's 48dp margin check then
// rejects the spot above a composer control and pins the menu high above it.
// Expo UI does not expose popup properties, so turn clipping off at prebuild;
// package.json builds expo-ui from source so the patched Kotlin is compiled.
const DROPDOWN_MENU_SOURCE = 'android/src/main/java/expo/modules/ui/menu/DropdownMenu.kt';
const DROPDOWN_MENU_PROPERTIES = `properties = PopupProperties(
        focusable = true,
        dismissOnBackPress = true,
        dismissOnClickOutside = true,
        clippingEnabled = false,
        usePlatformDefaultWidth = false
      )`;
function unclipDropdownMenu(source) {
  if (source.includes('clippingEnabled = false')) return source;
  const call = '      onDismissRequest = onDismissRequest\n    ) {';
  if (!source.includes(call)) throw new Error(`Expo UI's ${DROPDOWN_MENU_SOURCE} changed; update withPulpoAndroid's DropdownMenu patch.`);
  return source
    .replace('import androidx.compose.runtime.Composable\n', 'import androidx.compose.runtime.Composable\nimport androidx.compose.ui.window.PopupProperties\n')
    .replace(call, `      onDismissRequest = onDismissRequest,\n      ${DROPDOWN_MENU_PROPERTIES}\n    ) {`);
}

// Display math and wide tables scroll horizontally inside the chat, where the
// drawer's pan gesture and the vertical list both watch the same drag. Once a
// drag over one that overflows has moved past the touch slop, mostly sideways,
// it claims the drag, which also cancels the drawer's pan: that pan waits one
// more move after its own threshold to leave scrollers this chance. Claiming
// any earlier, on touch down, would cancel every gesture-handler gesture under
// the finger, the message long-press menu among them, before the touch has
// turned out to be a drag at all.
function horizontalScrollView(name, reclaimAfterChildren) {
  const dispatch = reclaimAfterChildren
    ? `    val handled = super.dispatchTouchEvent(event)
    if (claimed) parent?.requestDisallowInterceptTouchEvent(true)
    return handled`
    : '    return super.dispatchTouchEvent(event)';
  return `
private class ${name}(
  context: Context,
) : HorizontalScrollView(context) {
  private val touchSlop = ViewConfiguration.get(context).scaledTouchSlop
  private var downX = 0f
  private var downY = 0f
  private var deciding = false
  private var claimed = false

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        downX = event.x
        downY = event.y
        claimed = false
        deciding = canScrollHorizontally(1) || canScrollHorizontally(-1)
      }
      MotionEvent.ACTION_MOVE -> if (deciding) {
        val dx = abs(event.x - downX)
        val dy = abs(event.y - downY)
        if (dx > touchSlop || dy > touchSlop) {
          deciding = false
          claimed = dx > dy
          if (claimed) parent?.requestDisallowInterceptTouchEvent(true)
        }
      }
    }
${dispatch}
  }
}
`;
}

// Adds an import line before `before` unless the source has it.
function ensureImport(source, line, before) {
  return source.includes(line) ? source : source.replace(before, `${line}${before}`);
}

// An earlier prebuild may have patched the file already: its scroll view class
// (appended last) is replaced, so a rebuild takes the current one.
function withoutAppendedClass(source, name) {
  const start = source.indexOf(`\nprivate class ${name}(`);
  return start === -1 ? source : `${source.slice(0, start).trimEnd()}\n`;
}

const MATH_CONTAINER_SOURCE = 'android/src/math/java/com/swmansion/enriched/markdown/views/MathContainerView.kt';
const MATH_SCROLL_VIEW = horizontalScrollView('MathScrollView', false);
function claimMathScrollGestures(source) {
  if (source.includes(MATH_SCROLL_VIEW)) return source;
  const field = '  private val scrollView = HorizontalScrollView(context)\n';
  const patchedField = '  private val scrollView: HorizontalScrollView = MathScrollView(context)\n';
  let next = withoutAppendedClass(source, 'MathScrollView');
  const imports = ['import android.view.View\n', 'import android.widget.HorizontalScrollView\n', 'import kotlin.math.ceil\n'];
  if (!(next.includes(field) || next.includes(patchedField)) || !imports.every((line) => next.includes(line))) {
    throw new Error(`react-native-enriched-markdown's ${MATH_CONTAINER_SOURCE} changed; update withPulpoAndroid's math scroll patch.`);
  }
  next = ensureImport(next, 'import android.view.MotionEvent\n', 'import android.view.View\n');
  next = ensureImport(next, 'import android.view.ViewConfiguration\n', 'import android.widget.');
  next = ensureImport(next, 'import kotlin.math.abs\n', 'import kotlin.math.ceil\n');
  return next.replace(field, patchedField).trimEnd() + '\n' + MATH_SCROLL_VIEW;
}

// A table cell lets its parents intercept again as soon as a touch on it turns
// out not to be a link tap, which would also drop the table's claim, so a table
// restores its claim after its cells have seen each event.
const TABLE_CONTAINER_SOURCE = 'android/src/main/java/com/swmansion/enriched/markdown/views/TableContainerView.kt';
const TABLE_SCROLL_VIEW = horizontalScrollView('TableScrollView', true);
function claimTableScrollGestures(source) {
  if (source.includes(TABLE_SCROLL_VIEW)) return source;
  const field = '  private val scrollView =\n    HorizontalScrollView(context).apply {\n';
  const patchedField = '  private val scrollView: HorizontalScrollView =\n    TableScrollView(context).apply {\n';
  let next = withoutAppendedClass(source, 'TableScrollView');
  const imports = ['import android.view.MotionEvent\n', 'import android.view.View\n', 'import android.widget.HorizontalScrollView\n', 'import kotlin.math.ceil\n'];
  if (!(next.includes(field) || next.includes(patchedField)) || !imports.every((line) => next.includes(line))) {
    throw new Error(`react-native-enriched-markdown's ${TABLE_CONTAINER_SOURCE} changed; update withPulpoAndroid's table scroll patch.`);
  }
  next = ensureImport(next, 'import android.view.ViewConfiguration\n', 'import android.widget.');
  next = ensureImport(next, 'import kotlin.math.abs\n', 'import kotlin.math.ceil\n');
  return next.replace(field, patchedField).trimEnd() + '\n' + TABLE_SCROLL_VIEW;
}

// Markdown text is selectable, and Android lets a tap focus selectable text.
// That takes input from the field being typed in, though the keyboard stays up,
// and the chat scrolls to show the text. Only a selection focuses the text now:
// a long press or double tap starts one before the finger lifts, and a mouse
// drag has made one by then. A plain tap leaves focus where it was.
const MARKDOWN_TEXT_VIEW_SOURCE = 'android/src/main/java/com/swmansion/enriched/markdown/accessibility/AccessibleMarkdownTextView.kt';
const TAP_FOCUS_OVERRIDES = `    private var tapEnding = false

    override fun onTouchEvent(event: MotionEvent): Boolean {
      tapEnding = event.actionMasked == MotionEvent.ACTION_UP && !hasSelection()
      try {
        return super.onTouchEvent(event)
      } finally {
        tapEnding = false
      }
    }

    override fun requestFocus(
      direction: Int,
      previouslyFocusedRect: Rect?,
    ): Boolean = !tapEnding && super.requestFocus(direction, previouslyFocusedRect)

`;
function keepTapsFromFocusingText(source) {
  if (source.includes('private var tapEnding = false')) return source;
  const anchor = '    override fun onFocusChanged(\n';
  const imports = ['import android.graphics.Rect\n', 'import android.view.MotionEvent\n'];
  if (!source.includes(anchor) || !imports.every((line) => source.includes(line)) || source.includes('override fun onTouchEvent(') || source.includes('override fun requestFocus(')) {
    throw new Error(`react-native-enriched-markdown's ${MARKDOWN_TEXT_VIEW_SOURCE} changed; update withPulpoAndroid's tap focus patch.`);
  }
  return source.replace(anchor, `${TAP_FOCUS_OVERRIDES}${anchor}`);
}

// A list item's span sets the font of all its text, and Android applies spans in
// the order they were added. The item's span is added after the inline code
// inside it, so code in a list lost its monospace font and size. Re-adding the
// code spans after the item's span lets the code's own font win again.
const LIST_ITEM_RENDERER_SOURCE = 'android/src/main/java/com/swmansion/enriched/markdown/renderer/ListItemRenderer.kt';
const LIST_ITEM_CODE_SPANS = `
    for (code in builder.getSpans(start, itemEnd, CodeSpan::class.java)) {
      val codeStart = builder.getSpanStart(code)
      val codeEnd = builder.getSpanEnd(code)
      val codeFlags = builder.getSpanFlags(code)
      builder.removeSpan(code)
      builder.setSpan(code, codeStart, codeEnd, codeFlags)
    }
`;
function keepListItemCodeFont(source) {
  if (source.includes('CodeSpan::class.java')) return source;
  const itemSpan = '    builder.setSpan(span, start, itemEnd, SPAN_FLAGS_EXCLUSIVE_EXCLUSIVE)\n';
  const anchorImport = 'import com.swmansion.enriched.markdown.spans.BaseListSpan\n';
  if (!source.includes(itemSpan) || !source.includes(anchorImport)) {
    throw new Error(`react-native-enriched-markdown's ${LIST_ITEM_RENDERER_SOURCE} changed; update withPulpoAndroid's list item code font patch.`);
  }
  return source
    .replace(anchorImport, `${anchorImport}import com.swmansion.enriched.markdown.spans.CodeSpan\n`)
    .replace(itemSpan, `${itemSpan}${LIST_ITEM_CODE_SPANS}`);
}

// Changing the font size or the window's size must not restart the main
// activity, which would drop what the user had open. The assistant activity
// handles the same set itself. A display size, language or layout direction
// change does restart it: React Native reads the screen density and the layout
// direction only as it starts, and the app reopens where the user was.
const MAIN_ACTIVITY_RESTARTS_FOR = ['density', 'locale', 'layoutDirection'];

function keepThroughConfigChanges(activity) {
  const handled = new Set((activity.$['android:configChanges'] ?? '').split('|').filter(Boolean));
  for (const change of ASSIST_ACTIVITY_CONFIG_CHANGES.split('|')) handled.add(change);
  for (const change of MAIN_ACTIVITY_RESTARTS_FOR) handled.delete(change);
  activity.$['android:configChanges'] = [...handled].join('|');
}

// The share sheet offers Pulpo for anything; "Open with" for documents and
// images. modules/pulpo-file-import reads these intents on the main activity.
const OPENABLE_MIME_TYPES = [
  'application/pdf',
  'image/*',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
];
function incomingIntentFilter(action, data, attributes) {
  return {
    ...(attributes ? { $: attributes } : {}),
    action: [{ $: { 'android:name': action } }],
    category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
    data: data.map((attributes) => ({ $: attributes })),
  };
}
const INCOMING_INTENT_FILTERS = [
  incomingIntentFilter('android.intent.action.SEND', [{ 'android:mimeType': '*/*' }]),
  incomingIntentFilter('android.intent.action.SEND_MULTIPLE', [{ 'android:mimeType': '*/*' }]),
  // Below the default priority, Pulpo is listed when the user picks an app to
  // open a file with, but never stands between a plain open and the one viewer
  // that would otherwise take it directly. That includes the attachments Pulpo
  // opens itself, which it would otherwise offer to open in Pulpo.
  incomingIntentFilter('android.intent.action.VIEW', [
    { 'android:scheme': 'content' },
    ...OPENABLE_MIME_TYPES.map((mimeType) => ({ 'android:mimeType': mimeType })),
  ], { 'android:priority': '-1' }),
];
function intentFilterKey(filter) {
  const names = (entries) => (entries ?? []).map((entry) => entry?.$?.['android:name'] ?? '').sort();
  const data = (filter.data ?? []).map((entry) => JSON.stringify(Object.entries(entry?.$ ?? {}).sort())).sort();
  return JSON.stringify([names(filter.action), names(filter.category), data]);
}

// Long-pressing the app icon offers these. Android starts a static shortcut in
// a cleared task, which would tear down a running app, so the chat shortcuts go
// to modules/pulpo-shortcuts' invisible activity, which queues the request and
// brings the app forward as it is. Their icons are the app's own Material glyphs.
const SHORTCUTS_RESOURCE = 'pulpo_shortcuts';
const SHORTCUT_GLYPH_COLOR = '#1C1B1F';
const LAUNCHER_SHORTCUTS = [
  {
    id: 'new_chat',
    shortLabel: 'New chat',
    longLabel: 'New chat',
    glyph: 'edit_square',
    intent: {
      'android:action': 'android.intent.action.VIEW',
      'android:targetClass': 'expo.modules.pulposhortcuts.PulpoShortcutActivity',
      'android:data': 'pulpo://shortcuts?action=new-chat',
    },
  },
  {
    id: 'temporary_chat',
    shortLabel: 'Temporary',
    longLabel: 'Temporary chat',
    glyph: 'ghost_outline',
    intent: {
      'android:action': 'android.intent.action.VIEW',
      'android:targetClass': 'expo.modules.pulposhortcuts.PulpoShortcutActivity',
      'android:data': 'pulpo://shortcuts?action=temporary-chat',
    },
  },
  {
    // The assistant panel, as its Quick Settings tile opens it.
    id: 'ask',
    shortLabel: 'Ask Pulpo',
    longLabel: 'Ask Pulpo',
    glyph: 'mic',
    intent: {
      'android:action': 'android.intent.action.VOICE_ASSIST',
      'android:targetClass': 'expo.modules.pulpoassistant.PulpoAssistActivity',
    },
  },
];
function attributes(values, indent) {
  return Object.entries(values).map(([name, value]) => `${indent}${name}="${value}"`).join('\n');
}
function launcherShortcutsXml(packageName) {
  const shortcuts = LAUNCHER_SHORTCUTS.map((shortcut) => `  <shortcut
    android:shortcutId="${shortcut.id}"
    android:enabled="true"
    android:icon="@drawable/pulpo_shortcut_${shortcut.id}"
    android:shortcutShortLabel="@string/pulpo_shortcut_${shortcut.id}_short"
    android:shortcutLongLabel="@string/pulpo_shortcut_${shortcut.id}_long">
    <intent
${attributes({ ...shortcut.intent, 'android:targetPackage': packageName }, '      ')} />
  </shortcut>`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">\n${shortcuts.join('\n')}\n</shortcuts>\n`;
}
function launcherShortcutValuesXml(backgroundColor) {
  const strings = LAUNCHER_SHORTCUTS.flatMap((shortcut) => [
    `  <string name="pulpo_shortcut_${shortcut.id}_short">${shortcut.shortLabel}</string>`,
    `  <string name="pulpo_shortcut_${shortcut.id}_long">${shortcut.longLabel}</string>`,
  ]);
  return `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <color name="pulpo_shortcut_background">${backgroundColor}</color>\n  <color name="pulpo_shortcut_glyph">${SHORTCUT_GLYPH_COLOR}</color>\n${strings.join('\n')}\n</resources>\n`;
}
// Draws one of assets/material's square glyphs `size` units wide in the middle of a `canvas`-unit vector.
function shortcutGlyph(materialVector, canvas, size) {
  const viewport = Number(materialVector.match(/android:viewportWidth="([\d.]+)"/)?.[1]);
  const paths = [...materialVector.matchAll(/android:pathData="([^"]+)"/g)].map((match) => match[1]);
  if (!viewport || viewport !== Number(materialVector.match(/android:viewportHeight="([\d.]+)"/)?.[1]) || !paths.length) {
    throw new Error("A launcher shortcut's Material glyph is not a square vector with path data; update withPulpoAndroid's shortcut icons.");
  }
  const offset = (canvas - size) / 2;
  const scale = Number((size / viewport).toFixed(6));
  return `  <group android:translateX="${offset}" android:translateY="${offset}" android:scaleX="${scale}" android:scaleY="${scale}">
${paths.map((pathData) => `    <path android:fillColor="@color/pulpo_shortcut_glyph" android:pathData="${pathData}" />`).join('\n')}
  </group>`;
}
function vectorXml(size, content) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n  android:width="${size}dp"\n  android:height="${size}dp"\n  android:viewportWidth="${size}"\n  android:viewportHeight="${size}">\n${content}\n</vector>\n`;
}
// An adaptive icon (a 36dp glyph on the 108dp layer, 24dp once masked to 48dp) where the launcher
// supports them, and the same icon drawn whole for Android 7.1.
function launcherShortcutIcon(id, materialVector) {
  return {
    [`drawable/pulpo_shortcut_${id}_foreground.xml`]: vectorXml(108, shortcutGlyph(materialVector, 108, 36)),
    [`drawable-anydpi-v26/pulpo_shortcut_${id}.xml`]: `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/pulpo_shortcut_background" />
  <foreground android:drawable="@drawable/pulpo_shortcut_${id}_foreground" />
  <monochrome android:drawable="@drawable/pulpo_shortcut_${id}_foreground" />
</adaptive-icon>
`,
    [`drawable/pulpo_shortcut_${id}.xml`]: vectorXml(48, `  <path android:fillColor="@color/pulpo_shortcut_background" android:pathData="M0,24a24,24 0,1 0,48 0a24,24 0,1 0,-48 0z" />\n${shortcutGlyph(materialVector, 48, 24)}`),
  };
}
async function writeLauncherShortcutResources(projectRoot, resRoot, packageName, backgroundColor) {
  if (!packageName) throw new Error('withPulpoAndroid needs android.package to target the launcher shortcuts.');
  const files = {
    [`xml/${SHORTCUTS_RESOURCE}.xml`]: launcherShortcutsXml(packageName),
    [`values/${SHORTCUTS_RESOURCE}.xml`]: launcherShortcutValuesXml(backgroundColor),
  };
  for (const shortcut of LAUNCHER_SHORTCUTS) {
    const glyph = await fs.readFile(path.join(projectRoot, 'assets/material', `${shortcut.glyph}.xml`), 'utf8');
    Object.assign(files, launcherShortcutIcon(shortcut.id, glyph));
  }
  for (const [file, contents] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(resRoot, file)), { recursive: true });
    await fs.writeFile(path.join(resRoot, file), contents);
  }
}

// Android 12+ draws the system splash on expo-splash-screen's splashscreen_background.
// Pointing it at the wallpaper-tinted surface hands over to the first frame without
// a colour jump; older versions keep the static app.config colours.
const SPLASH_BACKGROUND_QUALIFIERS = ['values-v31', 'values-night-v31'];
async function writeSplashBackgroundResources(resRoot) {
  for (const qualifier of SPLASH_BACKGROUND_QUALIFIERS) {
    await fs.mkdir(path.join(resRoot, qualifier), { recursive: true });
    await fs.writeFile(path.join(resRoot, qualifier, 'pulpo_splash.xml'), '<resources>\n  <color name="splashscreen_background">@color/pulpo_surface</color>\n</resources>\n');
  }
}

function applyPulpoAndroidManifest(androidManifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(androidManifest);
  keepThroughConfigChanges(activity);
  if (!Array.isArray(activity['intent-filter'])) activity['intent-filter'] = [];
  // Replaced rather than kept, so a rebuild over an earlier prebuild takes the current attributes.
  const incoming = new Set(INCOMING_INTENT_FILTERS.map(intentFilterKey));
  activity['intent-filter'] = [
    ...activity['intent-filter'].filter((filter) => !incoming.has(intentFilterKey(filter))),
    ...INCOMING_INTENT_FILTERS.map((filter) => structuredClone(filter)),
  ];
  // Android reads static shortcuts from the launcher activity only.
  const shortcuts = { $: { 'android:name': 'android.app.shortcuts', 'android:resource': `@xml/${SHORTCUTS_RESOURCE}` } };
  activity['meta-data'] = [...(activity['meta-data'] ?? []).filter((item) => item?.$?.['android:name'] !== 'android.app.shortcuts'), shortcuts];
  return androidManifest;
}

// The few platform dialogs left (an Alert.alert the Material dialogs don't replace, a library's
// permission rationale) are AppCompat alert dialogs. Without this they take AppCompat's teal accent,
// small corners and capitalised buttons; with it they draw like the app's Material 3 dialogs, in
// its wallpaper-derived colors and night mode.
const ALERT_DIALOG_THEME = 'PulpoAlertDialog';
const ALERT_DIALOG_BACKGROUND = 'pulpo_alert_dialog_background';
function styleItems(items) {
  return Object.entries(items).map(([name, value]) => ({ $: { name }, _: value }));
}
const ALERT_DIALOG_STYLES = [
  {
    $: { name: ALERT_DIALOG_THEME, parent: 'ThemeOverlay.AppCompat.Dialog.Alert' },
    item: styleItems({
      colorPrimary: '@color/pulpo_primary',
      colorAccent: '@color/pulpo_primary',
      'android:colorPrimary': '@color/pulpo_primary',
      'android:colorAccent': '@color/pulpo_primary',
      'android:windowBackground': `@drawable/${ALERT_DIALOG_BACKGROUND}`,
      'android:backgroundDimAmount': '0.32',
      'android:textColorPrimary': '@color/pulpo_text',
      'android:textColorSecondary': '@color/pulpo_secondary',
      'android:textColorAlertDialogListItem': '@color/pulpo_text',
      'android:windowTitleStyle': '@style/PulpoAlertDialogTitle',
      buttonBarButtonStyle: '@style/PulpoAlertDialogButton',
      buttonBarPositiveButtonStyle: '@style/PulpoAlertDialogButton',
      buttonBarNegativeButtonStyle: '@style/PulpoAlertDialogButton',
      buttonBarNeutralButtonStyle: '@style/PulpoAlertDialogButton',
    }),
  },
  // Headline small, as Material 3 titles a dialog.
  {
    $: { name: 'PulpoAlertDialogTitle', parent: 'TextAppearance.AppCompat.Title' },
    item: styleItems({
      'android:textSize': '24sp',
      'android:textColor': '@color/pulpo_text',
      'android:fontFamily': 'sans-serif',
    }),
  },
  // Text buttons in the primary color with sentence-case labels.
  {
    $: { name: 'PulpoAlertDialogButton', parent: 'Widget.AppCompat.Button.ButtonBar.AlertDialog' },
    item: styleItems({ 'android:textAllCaps': 'false', textAllCaps: 'false' }),
  },
];
const ALERT_DIALOG_BACKGROUND_XML = `<?xml version="1.0" encoding="utf-8"?>
<inset xmlns:android="http://schemas.android.com/apk/res/android"
  android:insetLeft="24dp"
  android:insetTop="24dp"
  android:insetRight="24dp"
  android:insetBottom="24dp">
  <shape android:shape="rectangle">
    <corners android:radius="28dp" />
    <solid android:color="@color/pulpo_container" />
  </shape>
</inset>
`;
function applyPulpoAlertDialogTheme(styles) {
  styles = AndroidConfig.Styles.assignStylesValue(styles, {
    add: true, parent: AndroidConfig.Styles.getAppThemeGroup(), name: 'alertDialogTheme', value: `@style/${ALERT_DIALOG_THEME}`,
  });
  // Replaced rather than kept, so a rebuild over an earlier prebuild takes the current values.
  const names = new Set(ALERT_DIALOG_STYLES.map((style) => style.$.name));
  styles.resources.style = [
    ...(styles.resources.style ?? []).filter((style) => !names.has(style.$.name)),
    ...ALERT_DIALOG_STYLES.map((style) => structuredClone(style)),
  ];
  return styles;
}

// Resource aliases keep RN transcript surfaces in the same wallpaper-derived
// tonal family as the native Compose controls, and follow Android night mode.
module.exports = function withPulpoAndroid(config) {
  config = withAndroidManifest(config, (config) => {
    config.modResults = applyPulpoAndroidManifest(config.modResults);
    return config;
  });
  config = withAndroidStyles(config, (config) => {
    config.modResults = applyPulpoAlertDialogTheme(config.modResults);
    return config;
  });
  config = withMainApplication(config, (config) => {
    // Expo's host factory defaults to React Android's library build flag, which
    // can be false even in a debug app using prebuilt React Native artifacts.
    const source = config.modResults.contents;
    if (!source.includes('useDevSupport = BuildConfig.DEBUG')) {
      config.modResults.contents = source.replace('context = applicationContext,', 'context = applicationContext,\n      useDevSupport = BuildConfig.DEBUG,');
    }
    return config;
  });
  return withDangerousMod(config, ['android', async (config) => {
    const menu = path.join(path.dirname(require.resolve('@expo/ui/package.json', { paths: [config.modRequest.projectRoot] })), DROPDOWN_MENU_SOURCE);
    const menuSource = await fs.readFile(menu, 'utf8');
    const unclipped = unclipDropdownMenu(menuSource);
    if (unclipped !== menuSource) await fs.writeFile(menu, unclipped);
    const markdown = path.dirname(require.resolve('react-native-enriched-markdown/package.json', { paths: [config.modRequest.projectRoot] }));
    const math = path.join(markdown, MATH_CONTAINER_SOURCE);
    const mathSource = await fs.readFile(math, 'utf8');
    const claimed = claimMathScrollGestures(mathSource);
    if (claimed !== mathSource) await fs.writeFile(math, claimed);
    const table = path.join(markdown, TABLE_CONTAINER_SOURCE);
    const tableSource = await fs.readFile(table, 'utf8');
    const claimedTable = claimTableScrollGestures(tableSource);
    if (claimedTable !== tableSource) await fs.writeFile(table, claimedTable);
    const textView = path.join(markdown, MARKDOWN_TEXT_VIEW_SOURCE);
    const textViewSource = await fs.readFile(textView, 'utf8');
    const tapFocus = keepTapsFromFocusingText(textViewSource);
    if (tapFocus !== textViewSource) await fs.writeFile(textView, tapFocus);
    const listItem = path.join(markdown, LIST_ITEM_RENDERER_SOURCE);
    const listItemSource = await fs.readFile(listItem, 'utf8');
    const listItemCodeFont = keepListItemCodeFont(listItemSource);
    if (listItemCodeFont !== listItemSource) await fs.writeFile(listItem, listItemCodeFont);
    const root = path.join(config.modRequest.platformProjectRoot, 'app/src/main/res');
    const palettes = {
      values: { surface: '#FFFBFE', container: '#F3EDF7', text: '#1C1B1F', secondary: '#49454F', outline: '#CAC4D0', primary: '#6750A4', on_primary: '#FFFFFF', error: '#B3261E' },
      'values-night': { surface: '#1C1B1F', container: '#211F26', text: '#E6E1E5', secondary: '#CAC4D0', outline: '#49454F', primary: '#D0BCFF', on_primary: '#381E72', error: '#F2B8B5' },
      'values-v31': { surface: '@android:color/system_neutral1_10', container: '@android:color/system_neutral1_50', text: '@android:color/system_neutral1_900', secondary: '@android:color/system_neutral2_700', outline: '@android:color/system_neutral2_200', primary: '@android:color/system_accent1_600', on_primary: '@android:color/system_accent1_0', error: '#B3261E' },
      'values-night-v31': { surface: '@android:color/system_neutral1_900', container: '@android:color/system_neutral1_800', text: '@android:color/system_neutral1_100', secondary: '@android:color/system_neutral2_200', outline: '@android:color/system_neutral2_700', primary: '@android:color/system_accent1_200', on_primary: '@android:color/system_accent1_800', error: '#F2B8B5' },
    };
    for (const [qualifier, colors] of Object.entries(palettes)) {
      await fs.mkdir(path.join(root, qualifier), { recursive: true });
      await fs.writeFile(path.join(root, qualifier, 'pulpo_colors.xml'), '<resources>\n' + Object.entries(colors).map(([name, value]) => `  <color name="pulpo_${name}">${value}</color>`).join('\n') + '\n</resources>\n');
    }
    await writeSplashBackgroundResources(root);
    await fs.mkdir(path.join(root, 'drawable'), { recursive: true });
    await fs.writeFile(path.join(root, 'drawable', `${ALERT_DIALOG_BACKGROUND}.xml`), ALERT_DIALOG_BACKGROUND_XML);
    await writeLauncherShortcutResources(config.modRequest.projectRoot, root, config.android?.package, config.android?.adaptiveIcon?.backgroundColor ?? '#FFFFFF');
    return config;
  }]);
};
module.exports.unclipDropdownMenu = unclipDropdownMenu;
module.exports.claimMathScrollGestures = claimMathScrollGestures;
module.exports.claimTableScrollGestures = claimTableScrollGestures;
module.exports.keepListItemCodeFont = keepListItemCodeFont;
module.exports.keepTapsFromFocusingText = keepTapsFromFocusingText;
module.exports.applyPulpoAndroidManifest = applyPulpoAndroidManifest;
module.exports.applyPulpoAlertDialogTheme = applyPulpoAlertDialogTheme;
module.exports.writeLauncherShortcutResources = writeLauncherShortcutResources;
module.exports.writeSplashBackgroundResources = writeSplashBackgroundResources;
module.exports.OPENABLE_MIME_TYPES = OPENABLE_MIME_TYPES;
module.exports.LAUNCHER_SHORTCUTS = LAUNCHER_SHORTCUTS;
