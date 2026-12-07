package expo.modules.pulpodevicetools

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Health Connect opens this when the user asks why Pulpo wants health access (the permissions
 * rationale on Android 13 and lower, and the permission-usage link on Android 14+). It shows
 * Pulpo's privacy policy in the browser and gets out of the way.
 */
class PulpoHealthPermissionsRationaleActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    runCatching {
      startActivity(
        Intent(Intent.ACTION_VIEW, Uri.parse(PRIVACY_POLICY_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }
    finish()
  }

  companion object {
    const val PRIVACY_POLICY_URL = "https://help.pulpo.baby/privacy"
  }
}
