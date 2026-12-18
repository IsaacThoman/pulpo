package expo.modules.pulpofileimport

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class FileImporterCopyTest {
  @Test
  fun copiesExactLimitWithoutError() {
    val payload = ByteArray(1024) { (it % 127).toByte() }
    val output = ByteArrayOutputStream()
    val copied = FileImporter.copyLimited(ByteArrayInputStream(payload), output, 1024L)
    assertEquals(1024L, copied)
    assertArrayEquals(payload, output.toByteArray())
  }

  @Test
  fun stopsCopyingBeforeExceedingLimit() {
    val payload = ByteArray(20_000) { 1 }
    val output = ByteArrayOutputStream()
    try {
      FileImporter.copyLimited(ByteArrayInputStream(payload), output, 10_000L)
      fail("Expected FileImportException")
    } catch (error: FileImportException) {
      assertEquals("Attachment exceeds the 0.0 MB limit", error.message)
      assert(output.size() <= 10_000)
    }
  }

  @Test
  fun formatsSizeLimitMatchingClientCore() {
    assertEquals("25 MB", FileImporter.formatSizeLimit(25L * 1024L * 1024L))
    assertEquals("1.5 MB", FileImporter.formatSizeLimit(1_572_864L))
  }

  @Test
  fun clampsMaxBytesToHardCeiling() {
    assertEquals(FileImporter.MAX_COPY_BYTES, FileImporter.resolveMaxBytes(null))
    assertEquals(FileImporter.MAX_COPY_BYTES, FileImporter.resolveMaxBytes(-1L))
    assertEquals(FileImporter.MAX_COPY_BYTES, FileImporter.resolveMaxBytes(FileImporter.MAX_COPY_BYTES * 2))
    assertEquals(25L * 1024L * 1024L, FileImporter.resolveMaxBytes(25L * 1024L * 1024L))
    assertEquals(0L, FileImporter.resolveMaxBytes(0L))
  }
}
