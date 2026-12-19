package expo.modules.pulpoassistant.panel

import android.graphics.BitmapFactory
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.Window
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.activity.compose.PredictiveBackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.compose.foundation.Image
import expo.modules.pulpoassistant.R
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// region Theme

/** Whether the panel draws dark, following the app's appearance preference. */
@Composable
private fun panelIsDark(theme: String): Boolean = when (theme) {
  PanelConfig.THEME_DARK -> true
  PanelConfig.THEME_LIGHT -> false
  else -> isSystemInDarkTheme()
}

/** Material You (dynamic colors on API 31+) in the app's light/dark preference. */
@Composable
internal fun PulpoAssistantTheme(theme: String, content: @Composable () -> Unit) {
  val dark = panelIsDark(theme)
  val context = LocalContext.current
  val scheme = remember(dark, context) {
    when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
        if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
      dark -> darkColorScheme()
      else -> lightColorScheme()
    }
  }
  MaterialTheme(colorScheme = scheme, content = content)
}

// endregion

/**
 * Root of the assistant panel, shared by the voice session and the assist activity. [window] is the
 * host window, whose navigation bar icons are kept readable over the sheet in the panel's theme.
 */
@Composable
internal fun AssistantPanelRoot(model: PanelUiModel, actions: AssistantPanelActions, window: Window? = null) {
  val theme by remember(model) { derivedStateOf { model.panel.config.theme } }
  val dark = panelIsDark(theme)
  val view = LocalView.current
  if (window != null && !LocalInspectionMode.current) {
    SideEffect {
      WindowCompat.getInsetsController(window, view).isAppearanceLightNavigationBars = !dark
    }
  }
  PulpoAssistantTheme(theme) {
    key(model.sessionKey) {
      AssistantPanelSheet(model, actions)
    }
  }
}

/** How much narrower the sheet gets at the end of a predictive back swipe (Material 3 sheets). */
private val PREDICTIVE_BACK_SHRINK = 48.dp

@Composable
private fun AssistantPanelSheet(model: PanelUiModel, actions: AssistantPanelActions) {
  val colors = MaterialTheme.colorScheme
  val scope = rememberCoroutineScope()
  val inPreview = LocalInspectionMode.current
  // 1f = fully hidden below the screen, 0f = shown.
  val hidden = remember { Animatable(if (inPreview) 0f else 1f) }
  var dragOffset by remember { mutableFloatStateOf(0f) }
  var dismissing by remember { mutableStateOf(false) }
  // Predictive back gesture progress, 0f..1f; the sheet shrinks toward its bottom edge.
  val backProgress = remember { Animatable(0f) }
  val density = LocalDensity.current
  val dismissDistancePx = with(density) { 120.dp.toPx() }

  LaunchedEffect(Unit) {
    hidden.animateTo(0f, spring(dampingRatio = 0.92f, stiffness = Spring.StiffnessMediumLow))
  }

  val requestDismiss: () -> Unit = {
    if (!dismissing) {
      dismissing = true
      scope.launch {
        hidden.animateTo(1f, tween(durationMillis = 180))
        actions.dismiss()
      }
    }
  }

  if (LocalOnBackPressedDispatcherOwner.current != null) {
    PredictiveBackHandler(enabled = !dismissing) { progress ->
      try {
        progress.collect { event -> backProgress.snapTo(event.progress) }
        requestDismiss()
      } catch (cancelled: CancellationException) {
        scope.launch { backProgress.animateTo(0f, spring(stiffness = Spring.StiffnessMedium)) }
        throw cancelled
      }
    }
  }

  val uriHandler = remember(actions) {
    object : UriHandler {
      override fun openUri(uri: String) = actions.openExternalUrl(uri)
    }
  }

  val dragState = rememberDraggableState { delta ->
    dragOffset = (dragOffset + delta).coerceAtLeast(0f)
  }
  val dragModifier = Modifier.draggable(
    state = dragState,
    orientation = Orientation.Vertical,
    onDragStopped = { velocity ->
      if (dragOffset > dismissDistancePx || velocity > 2_000f) {
        requestDismiss()
      } else {
        animate(dragOffset, 0f, animationSpec = spring(stiffness = Spring.StiffnessMedium)) { value, _ ->
          dragOffset = value
        }
      }
    },
  )

  CompositionLocalProvider(LocalUriHandler provides uriHandler) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
      val conversationMaxHeight = maxHeight * 0.6f

      // Very light scrim; tapping outside the sheet dismisses like a system assistant.
      Box(
        Modifier
          .fillMaxSize()
          .graphicsLayer { alpha = 1f - hidden.value }
          .background(colors.scrim.copy(alpha = 0.24f))
          .clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            onClickLabel = "Close Pulpo",
            onClick = requestDismiss,
          )
          // Like a Material sheet's scrim: named, and reached after everything in the sheet.
          .semantics {
            contentDescription = "Close Pulpo"
            traversalIndex = 1f
          },
      )

      Surface(
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .semantics { paneTitle = "Pulpo assistant" }
          .windowInsetsPadding(WindowInsets.statusBars)
          .widthIn(max = 640.dp)
          .fillMaxWidth()
          .graphicsLayer {
            translationY = hidden.value * size.height + dragOffset
            if (size.width > 0f) {
              val scale = 1f - (PREDICTIVE_BACK_SHRINK.toPx() / size.width).coerceAtMost(1f) * backProgress.value
              scaleX = scale
              scaleY = scale
              transformOrigin = TransformOrigin(0.5f, 1f)
            }
          },
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        color = colors.surfaceContainerLow,
        contentColor = colors.onSurface,
        shadowElevation = 6.dp,
      ) {
        Column(
          Modifier
            .windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))
            .padding(bottom = 12.dp),
        ) {
          Column(dragModifier) {
            DragHandle()
            PanelHeader(model, actions, onClose = requestDismiss)
          }
          PanelBody(model, actions, conversationMaxHeight)
        }
      }
    }
  }
}

@Composable
private fun DragHandle() {
  Box(
    Modifier
      .fillMaxWidth()
      .padding(top = 12.dp, bottom = 4.dp),
    contentAlignment = Alignment.Center,
  ) {
    Box(
      Modifier
        .size(width = 32.dp, height = 4.dp)
        .background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f), CircleShape),
    )
  }
}

@Composable
private fun PanelHeader(model: PanelUiModel, actions: AssistantPanelActions, onClose: () -> Unit) {
  val panel = model.panel
  val colors = MaterialTheme.colorScheme
  val hasConversation = panel.turns.isNotEmpty()
  val interactive = !model.bootFailed && panel.phase != AssistantPanelState.PHASE_SIGNED_OUT
  Row(
    Modifier
      .fillMaxWidth()
      .padding(start = 24.dp, end = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Column(Modifier.weight(1f)) {
      Text(
        text = "Pulpo",
        style = MaterialTheme.typography.titleMedium,
        color = colors.onSurface,
        modifier = Modifier.semantics { heading() },
      )
      if (panel.modelName != null && interactive) {
        Text(
          text = panel.modelName,
          style = MaterialTheme.typography.labelMedium,
          color = colors.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    if (hasConversation && interactive) {
      PanelIconButton(R.drawable.pulpo_assistant_ic_edit, "New chat") {
        actions.sendIntent(PanelIntents.newChat())
      }
    }
    if (interactive) {
      PanelIconButton(
        icon = R.drawable.pulpo_assistant_ic_open_in_new,
        description = "Open in Pulpo",
        enabled = panel.chat.id != null,
      ) {
        actions.sendIntent(PanelIntents.openInApp())
      }
    }
    PanelIconButton(R.drawable.pulpo_assistant_ic_close, "Close", onClick = onClose)
  }
}

@Composable
private fun ColumnScope.PanelBody(
  model: PanelUiModel,
  actions: AssistantPanelActions,
  conversationMaxHeight: androidx.compose.ui.unit.Dp,
) {
  val panel = model.panel
  when {
    model.bootFailed -> BlockingMessage(
      message = AssistantPanelController.BOOT_FAILED_MESSAGE,
      onOpen = actions::openAppDirectly,
    )
    panel.phase == AssistantPanelState.PHASE_SIGNED_OUT -> BlockingMessage(
      message = panel.notice?.message ?: "Sign in to Pulpo to use the assistant.",
      onOpen = { actions.sendIntent(PanelIntents.openApp()) },
    )
    else -> {
      if (panel.turns.isNotEmpty() || model.echoes.isNotEmpty()) {
        Conversation(
          model = model,
          actions = actions,
          modifier = Modifier
            .weight(1f, fill = false)
            .heightIn(max = conversationMaxHeight),
        )
      }
      val notice = panel.notice ?: model.localNotice
      AnimatedVisibility(
        visible = notice != null,
        enter = fadeIn() + expandVertically(),
        exit = fadeOut() + shrinkVertically(),
      ) {
        if (notice != null) NoticeBanner(notice)
      }
      if (model.listening) {
        ListeningArea(model, actions)
      } else {
        BottomBar(model, actions)
      }
    }
  }
}

// region Conversation

@Composable
private fun Conversation(model: PanelUiModel, actions: AssistantPanelActions, modifier: Modifier) {
  val turns = model.panel.turns
  val echoes = model.echoes
  val listState = rememberLazyListState()
  var followBottom by remember { mutableStateOf(true) }

  // Stop following while the user drags; resume once they settle at the bottom again.
  LaunchedEffect(listState) {
    listState.interactionSource.interactions.collect { interaction ->
      if (interaction is DragInteraction.Start) {
        followBottom = false
        // Reading back through the conversation counts as using the panel.
        actions.keepAlive()
      }
    }
  }
  LaunchedEffect(listState) {
    snapshotFlow { listState.isScrollInProgress }.collect { scrolling ->
      if (!scrolling) followBottom = !listState.canScrollForward
    }
  }

  val itemCount = turns.size + echoes.size
  val last = turns.lastOrNull()
  val contentSignature = listOf(
    itemCount,
    last?.text?.length ?: 0,
    last?.activities?.size ?: 0,
    last?.confirmation?.id,
    last?.costLimit?.id,
    last?.error,
    last?.status,
  )
  LaunchedEffect(contentSignature) {
    if (followBottom && itemCount > 0) {
      listState.scrollToItem(itemCount - 1)
      listState.scrollBy(100_000f)
      followBottom = true
    }
  }

  val turnKeys = remember(turns) { uniqueKeys(turns.map { it.id }) }

  LazyColumn(
    state = listState,
    modifier = modifier.fillMaxWidth(),
    contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 12.dp),
    verticalArrangement = Arrangement.spacedBy(20.dp),
  ) {
    itemsIndexed(turns, key = { index, _ -> turnKeys[index] }) { _, turn ->
      TurnItem(turn, actions)
    }
    itemsIndexed(echoes, key = { index, echo -> "echo:$index:${echo.createdAt}" }) { index, echo ->
      Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        UserBubble(echo.text, echo.withScreen, echo.withPhoto)
        if (index == echoes.lastIndex) TypingIndicator()
      }
    }
  }
}

private fun uniqueKeys(ids: List<String>): List<String> {
  val seen = HashSet<String>()
  return ids.mapIndexed { index, id ->
    val base = "turn:${id.ifEmpty { "#$index" }}"
    if (seen.add(base)) base else "$base#$index".also { seen.add(it) }
  }
}

@Composable
private fun TurnItem(turn: PanelTurn, actions: AssistantPanelActions) {
  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (turn.userText.isNotBlank()) {
      UserBubble(turn.userText, turn.withScreen, turn.withPhoto)
    }
    if (turn.activities.isNotEmpty()) {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        turn.activities.forEach { ActivityRow(it) }
      }
    }
    if (turn.text.isNotBlank()) {
      // Long-press selects and copies, as in the app.
      SelectionContainer {
        MarkdownText(turn.text, Modifier.fillMaxWidth())
      }
    } else if (turn.isPending && turn.confirmation == null && turn.costLimit == null) {
      TypingIndicator()
    }
    turn.confirmation?.let { ConfirmationCard(it, actions) }
    turn.costLimit?.let { CostLimitCard(it, actions) }
    turn.error?.let {
      Text(
        text = it,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
      )
    }
  }
}

@Composable
private fun UserBubble(text: String, withScreen: Boolean, withPhoto: Boolean = false) {
  val colors = MaterialTheme.colorScheme
  Box(
    Modifier
      .fillMaxWidth()
      .padding(start = 48.dp),
    contentAlignment = Alignment.CenterEnd,
  ) {
    Surface(
      shape = RoundedCornerShape(20.dp),
      color = colors.secondaryContainer,
      contentColor = colors.onSecondaryContainer,
    ) {
      Row(
        Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (withScreen) {
          Icon(
            painter = painterResource(R.drawable.pulpo_assistant_ic_phone),
            contentDescription = "Asked about the screen",
            modifier = Modifier.size(16.dp),
          )
          Spacer(Modifier.width(8.dp))
        }
        if (withPhoto) {
          Icon(
            painter = painterResource(R.drawable.pulpo_assistant_ic_image),
            contentDescription = "Sent with a photo",
            modifier = Modifier.size(16.dp),
          )
          Spacer(Modifier.width(8.dp))
        }
        Text(text = text, style = MaterialTheme.typography.bodyLarge)
      }
    }
  }
}

@Composable
private fun ActivityRow(activity: PanelActivity) {
  val colors = MaterialTheme.colorScheme
  val failed = activity.state == PanelActivity.FAILED
  val tint = if (failed) colors.error else colors.onSurfaceVariant
  Row(
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier.semantics(mergeDescendants = true) {},
  ) {
    Icon(
      painter = painterResource(activityIcon(activity.icon)),
      contentDescription = null,
      tint = tint,
      modifier = Modifier.size(18.dp),
    )
    Spacer(Modifier.width(10.dp))
    Text(
      text = activity.label,
      style = MaterialTheme.typography.labelLarge,
      color = tint,
      modifier = Modifier.weight(1f, fill = false),
    )
    Spacer(Modifier.width(8.dp))
    when (activity.state) {
      PanelActivity.RUNNING -> CircularProgressIndicator(
        modifier = Modifier
          .size(14.dp)
          .semantics { contentDescription = "In progress" },
        strokeWidth = 2.dp,
        color = colors.primary,
      )
      PanelActivity.DONE -> Icon(
        painter = painterResource(R.drawable.pulpo_assistant_ic_check),
        contentDescription = "Done",
        tint = colors.primary,
        modifier = Modifier.size(16.dp),
      )
      else -> Icon(
        painter = painterResource(R.drawable.pulpo_assistant_ic_error),
        contentDescription = "Failed",
        tint = colors.error,
        modifier = Modifier.size(16.dp),
      )
    }
  }
}

@DrawableRes
internal fun activityIcon(key: String): Int = when (key) {
  "alarm" -> R.drawable.pulpo_assistant_ic_alarm
  "timer" -> R.drawable.pulpo_assistant_ic_timer
  "calendar" -> R.drawable.pulpo_assistant_ic_calendar
  "contact" -> R.drawable.pulpo_assistant_ic_contact
  "call" -> R.drawable.pulpo_assistant_ic_call
  "message" -> R.drawable.pulpo_assistant_ic_message
  "map" -> R.drawable.pulpo_assistant_ic_map
  "link" -> R.drawable.pulpo_assistant_ic_link
  "app" -> R.drawable.pulpo_assistant_ic_app
  "reminder" -> R.drawable.pulpo_assistant_ic_reminder
  "battery" -> R.drawable.pulpo_assistant_ic_battery
  "volume" -> R.drawable.pulpo_assistant_ic_volume
  "flashlight" -> R.drawable.pulpo_assistant_ic_flashlight
  "media" -> R.drawable.pulpo_assistant_ic_media
  "location" -> R.drawable.pulpo_assistant_ic_location
  "clipboard" -> R.drawable.pulpo_assistant_ic_clipboard
  "shortcut" -> R.drawable.pulpo_assistant_ic_shortcut
  "search" -> R.drawable.pulpo_assistant_ic_search
  "phone" -> R.drawable.pulpo_assistant_ic_phone
  "camera" -> R.drawable.pulpo_assistant_ic_camera
  "health" -> R.drawable.pulpo_assistant_ic_health
  "notifications" -> R.drawable.pulpo_assistant_ic_notifications
  "settings" -> R.drawable.pulpo_assistant_ic_settings
  "screen_time" -> R.drawable.pulpo_assistant_ic_screen_time
  "share" -> R.drawable.pulpo_assistant_ic_share
  "music" -> R.drawable.pulpo_assistant_ic_music
  "contact_add" -> R.drawable.pulpo_assistant_ic_contact_add
  "brightness" -> R.drawable.pulpo_assistant_ic_brightness
  else -> R.drawable.pulpo_assistant_ic_tool
}

@Composable
private fun TypingIndicator() {
  val transition = rememberInfiniteTransition(label = "typing")
  val color = MaterialTheme.colorScheme.onSurfaceVariant
  Row(
    horizontalArrangement = Arrangement.spacedBy(5.dp),
    modifier = Modifier
      .padding(vertical = 8.dp)
      .semantics { contentDescription = "Pulpo is thinking" },
  ) {
    repeat(3) { index ->
      val progress by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
          animation = tween(durationMillis = 520),
          repeatMode = RepeatMode.Reverse,
          initialStartOffset = StartOffset(index * 170),
        ),
        label = "dot$index",
      )
      Box(
        Modifier
          .size(8.dp)
          .graphicsLayer {
            alpha = 0.3f + 0.7f * progress
            translationY = -3.dp.toPx() * progress
          }
          .background(color, CircleShape),
      )
    }
  }
}

@Composable
private fun ConfirmationCard(confirmation: PanelConfirmation, actions: AssistantPanelActions) {
  val colors = MaterialTheme.colorScheme
  var expired by remember(confirmation.id, confirmation.expiresAt) {
    mutableStateOf(System.currentTimeMillis() >= confirmation.expiresAt)
  }
  LaunchedEffect(confirmation.id, confirmation.expiresAt) {
    if (confirmation.expiresAt != Long.MAX_VALUE) {
      val wait = confirmation.expiresAt - System.currentTimeMillis()
      if (wait > 0) delay(wait)
      expired = true
    }
  }
  OutlinedCard(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(20.dp),
    colors = CardDefaults.outlinedCardColors(containerColor = colors.surfaceContainerLow),
  ) {
    Column(Modifier.padding(start = 16.dp, end = 12.dp, top = 16.dp, bottom = 8.dp)) {
      Text(confirmation.title, style = MaterialTheme.typography.titleSmall, color = colors.onSurface)
      confirmation.detail?.let {
        Spacer(Modifier.height(4.dp))
        Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
      }
      if (!expired) {
        Spacer(Modifier.height(8.dp))
        DecisionButtons(
          denyLabel = confirmation.denyLabel,
          allowLabel = confirmation.allowLabel,
          busy = confirmation.busy,
          onDeny = { actions.sendIntent(PanelIntents.confirm(confirmation.id, allow = false)) },
          onAllow = { actions.sendIntent(PanelIntents.confirm(confirmation.id, allow = true)) },
        )
      } else {
        Spacer(Modifier.height(8.dp))
        Text(
          text = "Timed out. Ask again if you still want this.",
          style = MaterialTheme.typography.bodyMedium,
          color = colors.onSurfaceVariant,
          modifier = Modifier
            .padding(bottom = 8.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        )
      }
    }
  }
}

@Composable
private fun CostLimitCard(costLimit: PanelCostLimit, actions: AssistantPanelActions) {
  val colors = MaterialTheme.colorScheme
  OutlinedCard(
    modifier = Modifier.fillMaxWidth(),
    shape = RoundedCornerShape(20.dp),
    colors = CardDefaults.outlinedCardColors(containerColor = colors.surfaceContainerLow),
  ) {
    Column(Modifier.padding(start = 16.dp, end = 12.dp, top = 16.dp, bottom = 8.dp)) {
      Text(costLimit.label, style = MaterialTheme.typography.bodyMedium, color = colors.onSurface)
      Spacer(Modifier.height(8.dp))
      DecisionButtons(
        denyLabel = "Cancel",
        allowLabel = "Continue",
        busy = costLimit.busy,
        onDeny = { actions.sendIntent(PanelIntents.costLimit(costLimit.id, proceed = false)) },
        onAllow = { actions.sendIntent(PanelIntents.costLimit(costLimit.id, proceed = true)) },
      )
    }
  }
}

@Composable
private fun DecisionButtons(
  denyLabel: String,
  allowLabel: String,
  busy: Boolean,
  onDeny: () -> Unit,
  onAllow: () -> Unit,
) {
  Row(
    Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.End,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    TextButton(onClick = onDeny, enabled = !busy) { Text(denyLabel) }
    Spacer(Modifier.width(8.dp))
    Button(onClick = onAllow, enabled = !busy) {
      if (busy) {
        CircularProgressIndicator(
          modifier = Modifier.size(16.dp),
          strokeWidth = 2.dp,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.width(8.dp))
      }
      Text(allowLabel)
    }
  }
}

// endregion

// region Notice, blocking states

@Composable
private fun NoticeBanner(notice: PanelNotice) {
  val colors = MaterialTheme.colorScheme
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 4.dp)
      .semantics { liveRegion = LiveRegionMode.Polite },
    shape = RoundedCornerShape(16.dp),
    color = if (notice.isError) colors.errorContainer else colors.surfaceContainerHighest,
    contentColor = if (notice.isError) colors.onErrorContainer else colors.onSurfaceVariant,
  ) {
    Row(
      Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        painter = painterResource(
          if (notice.isError) R.drawable.pulpo_assistant_ic_error else R.drawable.pulpo_assistant_ic_info,
        ),
        contentDescription = null,
        modifier = Modifier.size(18.dp),
      )
      Spacer(Modifier.width(12.dp))
      Text(notice.message, style = MaterialTheme.typography.bodyMedium)
    }
  }
}

@Composable
private fun BlockingMessage(message: String, onOpen: () -> Unit) {
  Column(
    Modifier
      .fillMaxWidth()
      .padding(horizontal = 24.dp, vertical = 24.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Text(
      text = message,
      style = MaterialTheme.typography.bodyLarge,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
      modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
    Spacer(Modifier.height(20.dp))
    Button(onClick = onOpen) {
      Icon(
        painter = painterResource(R.drawable.pulpo_assistant_ic_open_in_new),
        contentDescription = null,
        modifier = Modifier.size(18.dp),
      )
      Spacer(Modifier.width(8.dp))
      Text("Open Pulpo")
    }
  }
}

// endregion

// region Listening

@Composable
private fun ListeningArea(model: PanelUiModel, actions: AssistantPanelActions) {
  val view = LocalView.current
  val colors = MaterialTheme.colorScheme
  LaunchedEffect(Unit) {
    view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
  }
  Column(
    Modifier
      .fillMaxWidth()
      .padding(horizontal = 24.dp, vertical = 8.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    // What is on screen can be attached while speaking, not only after switching to the keyboard.
    ContextChips(model, actions, offerSave = false, modifier = Modifier.padding(bottom = 8.dp))
    val heard = model.partialTranscript
    // Not a live region: TalkBack reading each partial transcript aloud would be heard by the microphone.
    Text(
      text = heard.ifBlank { "Listening…" },
      style = MaterialTheme.typography.headlineSmall,
      color = if (heard.isBlank()) colors.onSurfaceVariant else colors.onSurface,
      textAlign = TextAlign.Center,
      maxLines = 4,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier
        .fillMaxWidth()
        .animateContentSize(),
    )
    Spacer(Modifier.height(12.dp))
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
      ListeningOrb(level = model.level, onClick = actions::finishListening)
      PanelIconButton(
        icon = R.drawable.pulpo_assistant_ic_keyboard,
        description = "Type instead",
        modifier = Modifier.align(Alignment.CenterEnd),
        onClick = actions::cancelListening,
      )
    }
  }
}

@Composable
private fun ListeningOrb(level: Float, onClick: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val smoothed by animateFloatAsState(
    targetValue = level,
    animationSpec = spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessLow),
    label = "level",
  )
  val breathe by rememberInfiniteTransition(label = "orb").animateFloat(
    initialValue = 0f,
    targetValue = 1f,
    animationSpec = infiniteRepeatable(tween(1_400), RepeatMode.Reverse),
    label = "breathe",
  )
  Box(Modifier.size(112.dp), contentAlignment = Alignment.Center) {
    Box(
      Modifier
        .size(112.dp)
        .graphicsLayer {
          val scale = 0.64f + 0.36f * maxOf(smoothed, breathe * 0.18f)
          scaleX = scale
          scaleY = scale
        }
        .background(colors.primary.copy(alpha = 0.14f), CircleShape),
    )
    Box(
      Modifier
        .size(88.dp)
        .graphicsLayer {
          val scale = 0.8f + 0.2f * maxOf(smoothed, breathe * 0.25f)
          scaleX = scale
          scaleY = scale
        }
        .background(colors.primary.copy(alpha = 0.22f), CircleShape),
    )
    Surface(
      onClick = onClick,
      shape = CircleShape,
      color = colors.primary,
      contentColor = colors.onPrimary,
      modifier = Modifier
        .size(64.dp)
        .semantics {
          contentDescription = "Stop listening and send"
          role = Role.Button
        },
    ) {
      Box(contentAlignment = Alignment.Center) {
        Icon(
          painter = painterResource(R.drawable.pulpo_assistant_ic_mic),
          contentDescription = null,
          modifier = Modifier.size(28.dp),
        )
      }
    }
  }
}

// endregion

// region Bottom bar

@Composable
private fun BottomBar(model: PanelUiModel, actions: AssistantPanelActions) {
  Column(
    Modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp)
      .padding(top = 4.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    ContextChips(model, actions, offerSave = true)
    InputPill(model, actions)
  }
}

/** The attached photo, "Ask about this screen" and (when [offerSave]) "Save chat" chips. */
@Composable
private fun ContextChips(
  model: PanelUiModel,
  actions: AssistantPanelActions,
  offerSave: Boolean,
  modifier: Modifier = Modifier,
) {
  val panel = model.panel
  val screen = panel.screenContext
  val chat = panel.chat
  val showSave = offerSave && chat.temporary && chat.id != null
  val photo = panel.photo
  if (!screen.available && !showSave && photo == null) return
  Row(
    modifier.horizontalScroll(rememberScrollState()),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (photo != null) {
      FilterChip(
        selected = true,
        onClick = { actions.sendIntent(PanelIntents.removePhoto()) },
        label = { Text("Photo attached", maxLines = 1) },
        leadingIcon = { PhotoThumbnail(photo.path, Modifier.size(FilterChipDefaults.IconSize)) },
        trailingIcon = {
          Icon(
            painter = painterResource(R.drawable.pulpo_assistant_ic_close),
            contentDescription = "Remove photo",
            modifier = Modifier.size(FilterChipDefaults.IconSize),
          )
        },
      )
    }
    if (screen.available) {
      FilterChip(
        selected = screen.included,
        onClick = { actions.sendIntent(PanelIntents.toggleScreenContext()) },
        label = {
          Text(
            text = if (screen.label != null) "Ask about this screen · ${screen.label}" else "Ask about this screen",
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 260.dp),
          )
        },
        leadingIcon = {
          Icon(
            painter = painterResource(
              if (screen.included) R.drawable.pulpo_assistant_ic_check else R.drawable.pulpo_assistant_ic_phone,
            ),
            contentDescription = null,
            modifier = Modifier.size(FilterChipDefaults.IconSize),
          )
        },
      )
    }
    if (showSave) {
      FilterChip(
        selected = chat.saved,
        onClick = {
          if (!chat.saved && !chat.saving) actions.sendIntent(PanelIntents.saveChat())
        },
        label = { Text(if (chat.saved) "Saved" else "Save chat") },
        leadingIcon = {
          when {
            chat.saving -> CircularProgressIndicator(
              modifier = Modifier.size(FilterChipDefaults.IconSize),
              strokeWidth = 2.dp,
            )
            else -> Icon(
              painter = painterResource(
                if (chat.saved) R.drawable.pulpo_assistant_ic_check else R.drawable.pulpo_assistant_ic_bookmark,
              ),
              contentDescription = null,
              modifier = Modifier.size(FilterChipDefaults.IconSize),
            )
          }
        },
      )
    }
  }
}

@Composable
private fun InputPill(model: PanelUiModel, actions: AssistantPanelActions) {
  val colors = MaterialTheme.colorScheme
  val panel = model.panel
  val focusRequester = remember { FocusRequester() }
  val keyboard = LocalSoftwareKeyboardController.current
  val windowInfo = LocalWindowInfo.current
  val hasText = model.input.text.isNotBlank()

  LaunchedEffect(model.focusInputRequest) {
    if (model.focusInputRequest > 0) {
      runCatching { focusRequester.requestFocus() }
      // The session window may still be animating in; wait for focus before asking for the IME.
      snapshotFlow { windowInfo.isWindowFocused }.first { it }
      delay(50)
      keyboard?.show()
    }
  }

  Surface(
    shape = RoundedCornerShape(28.dp),
    color = colors.surfaceContainerHighest,
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 56.dp),
  ) {
    Row(
      Modifier.padding(start = 4.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      PanelIconButton(
        icon = R.drawable.pulpo_assistant_ic_add_photo,
        description = if (panel.photo != null) "Replace photo" else "Add photo",
        onClick = actions::pickPhoto,
      )
      Box(
        Modifier
          .weight(1f)
          .padding(vertical = 10.dp),
        contentAlignment = Alignment.CenterStart,
      ) {
        if (model.input.text.isEmpty()) {
          Text(
            text = "Ask Pulpo",
            style = MaterialTheme.typography.bodyLarge,
            color = colors.onSurfaceVariant,
          )
        }
        BasicTextField(
          value = model.input,
          onValueChange = actions::updateInput,
          modifier = Modifier
            .fillMaxWidth()
            .focusRequester(focusRequester),
          textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
          cursorBrush = SolidColor(colors.primary),
          keyboardOptions = KeyboardOptions(
            capitalization = KeyboardCapitalization.Sentences,
            imeAction = ImeAction.Send,
          ),
          keyboardActions = KeyboardActions(onSend = { if (hasText) actions.submitInput() }),
          maxLines = 5,
        )
      }
      Spacer(Modifier.width(4.dp))
      when {
        panel.isResponding -> FilledTonalIconButton(
          onClick = { actions.sendIntent(PanelIntents.stopResponse()) },
          modifier = Modifier.size(48.dp),
        ) {
          Icon(painterResource(R.drawable.pulpo_assistant_ic_stop), contentDescription = "Stop response")
        }
        hasText -> FilledIconButton(
          onClick = actions::submitInput,
          modifier = Modifier.size(48.dp),
        ) {
          Icon(painterResource(R.drawable.pulpo_assistant_ic_arrow_up), contentDescription = "Send")
        }
        panel.speaking -> FilledTonalIconButton(
          onClick = { actions.sendIntent(PanelIntents.stopSpeaking()) },
          modifier = Modifier.size(48.dp),
        ) {
          Icon(painterResource(R.drawable.pulpo_assistant_ic_volume_off), contentDescription = "Stop speaking")
        }
        else -> IconButton(
          onClick = actions::startListening,
          modifier = Modifier.size(48.dp),
        ) {
          Icon(
            painterResource(R.drawable.pulpo_assistant_ic_mic),
            contentDescription = "Speak",
            tint = colors.onSurfaceVariant,
          )
        }
      }
    }
  }
}

/** A small preview of the attached photo, falling back to the image icon while it loads. */
@Composable
private fun PhotoThumbnail(path: String, modifier: Modifier) {
  val thumbnail by produceState<ImageBitmap?>(initialValue = null, path) {
    value = withContext(Dispatchers.IO) {
      runCatching {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 96) sample *= 2
        BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
      }.getOrNull()
    }
  }
  val image = thumbnail
  if (image != null) {
    Image(
      bitmap = image,
      contentDescription = null,
      contentScale = ContentScale.Crop,
      modifier = modifier.clip(RoundedCornerShape(4.dp)),
    )
  } else {
    Icon(painter = painterResource(R.drawable.pulpo_assistant_ic_image), contentDescription = null, modifier = modifier)
  }
}

// endregion

@Composable
private fun PanelIconButton(
  @DrawableRes icon: Int,
  description: String,
  modifier: Modifier = Modifier,
  enabled: Boolean = true,
  onClick: () -> Unit,
) {
  IconButton(onClick = onClick, enabled = enabled, modifier = modifier.size(48.dp)) {
    Icon(
      painter = painterResource(icon),
      contentDescription = description,
      tint = if (enabled) MaterialTheme.colorScheme.onSurfaceVariant else LocalContentColor.current,
      modifier = Modifier.size(24.dp),
    )
  }
}
