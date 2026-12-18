package expo.modules.pulpofileclipboard

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class PastedFilesCopyTest {
  @Test
  fun copiesExactLimitWithoutError() {
    val payload = ByteArray(2048) { (it % 127).toByte() }
    val output = ByteArrayOutputStream()
    val copied = PastedFiles.copyLimited(ByteArrayInputStream(payload), output, 2048L, "clip.bin")
    assertEquals(2048L, copied)
    assertArrayEquals(payload, output.toByteArray())
  }

  @Test
  fun rejectsOversizedStreamBeforeWritingPastLimit() {
    val payload = ByteArray(30_000) { 2 }
    val output = ByteArrayOutputStream()
    try {
      PastedFiles.copyLimited(ByteArrayInputStream(payload), output, 16_384L, "video.mp4")
      fail("Expected PastedFileLimitException")
    } catch (error: PastedFileLimitException) {
      assertEquals("video.mp4", error.fileName)
      assertEquals("Attachment exceeds the 0.0 MB limit", error.message)
      assert(output.size() <= 16_384)
    }
  }

  @Test
  fun formatsAndClampsLimits() {
    assertEquals("25 MB", PastedFiles.formatSizeLimit(25L * 1024L * 1024L))
    assertEquals(PastedFiles.MAX_COPY_BYTES, PastedFiles.resolveMaxBytes(null))
    assertEquals(PastedFiles.MAX_COPY_BYTES, PastedFiles.resolveMaxBytes(PastedFiles.MAX_COPY_BYTES + 1))
    assertEquals(10L * 1024L * 1024L, PastedFiles.resolveMaxBytes(10L * 1024L * 1024L))
  }
}
