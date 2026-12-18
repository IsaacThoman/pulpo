package expo.modules.pulpoassistant

import android.speech.SpeechRecognizer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechSupportTest {
  @Test
  fun `selectSystemRecognizer prefers Google TTS over Android System Intelligence`() {
    val candidates = listOf(
      RecognizerCandidate("com.google.android.as", "AiAiRecognitionService", isSystem = true),
      RecognizerCandidate("com.google.android.tts", "GoogleTTSRecognitionService", isSystem = true),
      RecognizerCandidate("com.google.android.googlequicksearchbox", "GoogleRecognitionService", isSystem = true),
    )

    val selected = SpeechSupport.selectSystemRecognizer(
      candidates = candidates,
      configuredPackage = "ai.pulpo.mobile",
      configuredClass = "expo.modules.pulpoassistant.PulpoRecognitionService",
    )

    assertEquals("com.google.android.tts", selected?.packageName)
  }

  @Test
  fun `selectSystemRecognizer honors configured non-Pulpo service normally`() {
    val candidates = listOf(
      RecognizerCandidate("com.google.android.tts", "GoogleTTSRecognitionService", isSystem = true),
      RecognizerCandidate("com.samsung.android.bixby.agent", "BixbyRecognitionService", isSystem = true),
    )

    val selected = SpeechSupport.selectSystemRecognizer(
      candidates = candidates,
      configuredPackage = "com.samsung.android.bixby.agent",
      configuredClass = "BixbyRecognitionService",
    )

    assertEquals("com.samsung.android.bixby.agent", selected?.packageName)
  }

  @Test
  fun `selectSystemRecognizer avoids com google android as when falling back from on-device`() {
    val candidates = listOf(
      RecognizerCandidate("com.google.android.as", "AiAiRecognitionService", isSystem = true),
      RecognizerCandidate("com.google.android.tts", "GoogleTTSRecognitionService", isSystem = true),
    )

    val selected = SpeechSupport.selectSystemRecognizer(
      candidates = candidates,
      configuredPackage = "com.google.android.as",
      configuredClass = "AiAiRecognitionService",
      preferNonIntelligence = true,
    )

    assertEquals("com.google.android.tts", selected?.packageName)
  }

  @Test
  fun `selectSystemRecognizer still returns com google android as if it is the only option`() {
    val candidates = listOf(
      RecognizerCandidate("com.google.android.as", "AiAiRecognitionService", isSystem = true),
    )

    val selected = SpeechSupport.selectSystemRecognizer(
      candidates = candidates,
      configuredPackage = null,
      configuredClass = null,
      preferNonIntelligence = true,
    )

    assertEquals("com.google.android.as", selected?.packageName)
  }

  @Test
  fun `nextRecoveryStep retries on-device once then falls back to system on server disconnect`() {
    val first = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechSupport.ERROR_SERVER_DISCONNECTED,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 0,
      onDeviceRetried = false,
      systemTried = false,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.ON_DEVICE, SpeechSupport.RETRY_DELAY_MS), first)

    val second = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechSupport.ERROR_SERVER_DISCONNECTED,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 1,
      onDeviceRetried = true,
      systemTried = false,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.SYSTEM, SpeechSupport.RETRY_DELAY_MS), second)

    val third = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.SYSTEM,
      error = SpeechSupport.ERROR_SERVER_DISCONNECTED,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 2,
      onDeviceRetried = true,
      systemTried = true,
      systemRetried = false,
    )
    assertNull(third)
  }

  @Test
  fun `nextRecoveryStep falls back to system on on-device client or rate-limit errors`() {
    val onClient = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechRecognizer.ERROR_CLIENT,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 0,
      onDeviceRetried = false,
      systemTried = false,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.SYSTEM, SpeechSupport.RETRY_DELAY_MS), onClient)

    val onTooMany = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechSupport.ERROR_TOO_MANY_REQUESTS,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 0,
      onDeviceRetried = false,
      systemTried = false,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.SYSTEM, SpeechSupport.RETRY_DELAY_MS), onTooMany)
  }

  @Test
  fun `nextRecoveryStep retries on-device once on client error when no system recognizer exists`() {
    val step = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechRecognizer.ERROR_CLIENT,
      hasSystemRecognizer = false,
      recoveryAttemptsUsed = 0,
      onDeviceRetried = false,
      systemTried = false,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.ON_DEVICE, SpeechSupport.RETRY_DELAY_MS), step)

    val afterRetry = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechRecognizer.ERROR_CLIENT,
      hasSystemRecognizer = false,
      recoveryAttemptsUsed = 1,
      onDeviceRetried = true,
      systemTried = false,
      systemRetried = false,
    )
    assertNull(afterRetry)
  }

  @Test
  fun `nextRecoveryStep retries system recognizer once on transient errors`() {
    val first = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.SYSTEM,
      error = SpeechRecognizer.ERROR_CLIENT,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 0,
      onDeviceRetried = false,
      systemTried = true,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.SYSTEM, SpeechSupport.RETRY_DELAY_MS), first)

    val second = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.SYSTEM,
      error = SpeechRecognizer.ERROR_CLIENT,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 1,
      onDeviceRetried = false,
      systemTried = true,
      systemRetried = true,
    )
    assertNull(second)
  }

  @Test
  fun `nextRecoveryStep falls back on language error from on-device only`() {
    val fromOnDevice = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.ON_DEVICE,
      error = SpeechSupport.ERROR_LANGUAGE_UNAVAILABLE,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 0,
      onDeviceRetried = false,
      systemTried = false,
      systemRetried = false,
    )
    assertEquals(SpeechRetryStep(SpeechMode.SYSTEM, SpeechSupport.RETRY_DELAY_MS), fromOnDevice)

    val fromSystem = SpeechSupport.nextRecoveryStep(
      currentMode = SpeechMode.SYSTEM,
      error = SpeechSupport.ERROR_LANGUAGE_UNAVAILABLE,
      hasSystemRecognizer = true,
      recoveryAttemptsUsed = 1,
      onDeviceRetried = false,
      systemTried = true,
      systemRetried = false,
    )
    assertNull(fromSystem)
  }

  @Test
  fun `nextRecoveryStep does not retry non-transient errors`() {
    val nonTransient = listOf(
      SpeechRecognizer.ERROR_NO_MATCH,
      SpeechRecognizer.ERROR_SPEECH_TIMEOUT,
      SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS,
      SpeechRecognizer.ERROR_NETWORK,
      SpeechRecognizer.ERROR_AUDIO,
      SpeechRecognizer.ERROR_RECOGNIZER_BUSY,
    )
    for (code in nonTransient) {
      assertFalse("expected $code not transient", SpeechSupport.isTransientError(code))
      assertNull(
        SpeechSupport.nextRecoveryStep(
          currentMode = SpeechMode.ON_DEVICE,
          error = code,
          hasSystemRecognizer = true,
          recoveryAttemptsUsed = 0,
          onDeviceRetried = false,
          systemTried = false,
          systemRetried = false,
        ),
      )
    }
    assertTrue(SpeechSupport.isTransientError(SpeechRecognizer.ERROR_CLIENT))
    assertTrue(SpeechSupport.isTransientError(SpeechSupport.ERROR_TOO_MANY_REQUESTS))
    assertTrue(SpeechSupport.isTransientError(SpeechSupport.ERROR_SERVER_DISCONNECTED))
  }
}
