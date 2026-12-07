package expo.modules.pulpodevicetools

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.reflect.KClass
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** `health_read`: reads one Health Connect metric over a date range. Read-only. */
class HealthPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("health_read")

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val metric = ToolArgs.string(args, "metric")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: metric.")
    val recordType = METRIC_RECORDS[metric]
      ?: return PhoneToolResult.Failure(
        "invalid_arguments",
        "Unsupported metric \"$metric\". Use ${METRIC_RECORDS.keys.joinToString(", ")}.",
      )
    val startMs = ToolArgs.parseIsoTimestamp(args["startIso"] ?: args["start"])
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing or invalid startIso.")
    val endMs = ToolArgs.parseIsoTimestamp(args["endIso"] ?: args["end"])
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing or invalid endIso.")
    if (endMs <= startMs) {
      return PhoneToolResult.Failure("invalid_arguments", "endIso must be after startIso.")
    }

    val context = toolContext.context
    when (sdkStatus(context)) {
      HealthConnectClient.SDK_AVAILABLE -> Unit
      HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> return PhoneToolResult.Failure(
        "unavailable",
        "Health Connect needs to be installed or updated from the Play Store before Pulpo can read health data.",
      )
      else -> return PhoneToolResult.Failure("unavailable", "Health Connect isn't available on this phone.")
    }

    val permission = HealthPermission.getReadPermission(recordType)
    val range = TimeRangeFilter.between(Instant.ofEpochMilli(startMs), Instant.ofEpochMilli(endMs))
    return try {
      runBlocking {
        withTimeout(HEALTH_TIMEOUT_MS) {
          val client = HealthConnectClient.getOrCreate(context)
          if (permission !in client.permissionController.getGrantedPermissions()) {
            return@withTimeout PhoneToolResult.Failure(
              "permission_denied",
              "Pulpo doesn't have Health Connect access to ${METRIC_LABELS[metric]}. Allow it under Settings → Assistant & Phone → Health.",
            )
          }
          val period = "${formatDateTime(startMs)} – ${formatDateTime(endMs)}"
          when (metric) {
            "steps" -> readSteps(client, range, period)
            "distance" -> readDistance(client, range, period)
            "active_calories" -> readActiveCalories(client, range, period)
            "heart_rate" -> readHeartRate(client, range, period)
            "sleep" -> readSleep(client, range, period)
            "exercise" -> readExercise(client, range, period)
            else -> readWeight(client, range, period)
          }
        }
      }
    } catch (security: SecurityException) {
      PhoneToolResult.Failure(
        "permission_denied",
        security.message ?: "Health Connect refused the read. Pulpo can only read health data while it's open.",
      )
    } catch (timeout: kotlinx.coroutines.TimeoutCancellationException) {
      PhoneToolResult.Failure("timeout", "Health Connect took too long to answer.")
    } catch (remote: android.os.RemoteException) {
      PhoneToolResult.Failure("unavailable", "Couldn't reach Health Connect: ${remote.message ?: "remote error"}.")
    } catch (io: java.io.IOException) {
      PhoneToolResult.Failure("unavailable", "Couldn't reach Health Connect: ${io.message ?: "I/O error"}.")
    }
  }

  private suspend fun readSteps(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val result = client.aggregate(AggregateRequest(setOf(StepsRecord.COUNT_TOTAL), range))
    val steps = result[StepsRecord.COUNT_TOTAL] ?: 0L
    return PhoneToolResult.Success(
      text = "Steps ($period): ${String.format(Locale.getDefault(), "%,d", steps)}.",
      data = mapOf("metric" to "steps", "steps" to steps, "sources" to result.dataOrigins.map { it.packageName }),
    )
  }

  private suspend fun readDistance(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val result = client.aggregate(AggregateRequest(setOf(DistanceRecord.DISTANCE_TOTAL), range))
    val meters = result[DistanceRecord.DISTANCE_TOTAL]?.inMeters ?: 0.0
    val km = meters / 1000.0
    val miles = meters / 1609.344
    return PhoneToolResult.Success(
      text = String.format(Locale.US, "Distance (%s): %.2f km (%.2f mi).", period, km, miles),
      data = mapOf("metric" to "distance", "meters" to meters.roundToLong(), "sources" to result.dataOrigins.map { it.packageName }),
    )
  }

  private suspend fun readActiveCalories(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val result = client.aggregate(AggregateRequest(setOf(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL), range))
    val kcal = result[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories ?: 0.0
    return PhoneToolResult.Success(
      text = "Active calories burned ($period): ${kcal.roundToInt()} kcal.",
      data = mapOf("metric" to "active_calories", "kilocalories" to kcal.roundToInt(), "sources" to result.dataOrigins.map { it.packageName }),
    )
  }

  private suspend fun readHeartRate(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val result = client.aggregate(
      AggregateRequest(
        setOf(HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MAX, HeartRateRecord.MEASUREMENTS_COUNT),
        range,
      ),
    )
    val count = result[HeartRateRecord.MEASUREMENTS_COUNT] ?: 0L
    if (count == 0L) {
      return PhoneToolResult.Success(
        text = "No heart rate readings ($period).",
        data = mapOf("metric" to "heart_rate", "measurements" to 0),
      )
    }
    val min = result[HeartRateRecord.BPM_MIN]
    val avg = result[HeartRateRecord.BPM_AVG]
    val max = result[HeartRateRecord.BPM_MAX]
    return PhoneToolResult.Success(
      text = "Heart rate ($period): average $avg bpm, min $min, max $max, from $count readings.",
      data = mapOf(
        "metric" to "heart_rate",
        "minBpm" to min,
        "avgBpm" to avg,
        "maxBpm" to max,
        "measurements" to count,
        "sources" to result.dataOrigins.map { it.packageName },
      ),
    )
  }

  private suspend fun readSleep(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val all = readAllRecords(client, range, SleepSessionRecord::class)
    val sessions = all.takeLast(MAX_SESSIONS)
    if (sessions.isEmpty()) {
      return PhoneToolResult.Success(text = "No sleep sessions ($period).", data = mapOf("metric" to "sleep", "sessions" to emptyList<Any>()))
    }
    val items = sessions.map { session ->
      val minutes = Duration.between(session.startTime, session.endTime).toMinutes()
      mapOf(
        "start" to ToolArgs.formatIso(session.startTime.toEpochMilli()),
        "end" to ToolArgs.formatIso(session.endTime.toEpochMilli()),
        "minutes" to minutes,
        "title" to session.title,
        "source" to session.metadata.dataOrigin.packageName,
      )
    }
    val total = all.sumOf { Duration.between(it.startTime, it.endTime).toMinutes() }
    val lines = sessions.zip(items).joinToString("\n") { (session, item) ->
      "- ${formatDateTime(session.startTime.toEpochMilli())} → ${formatDateTime(session.endTime.toEpochMilli())}: ${formatMinutes(item["minutes"] as Long)}"
    }
    return PhoneToolResult.Success(
      text = "Sleep ($period): ${all.size} session(s), ${formatMinutes(total)} total, ${formatMinutes(total / all.size)} average.${shownNote(sessions.size, all.size)}\n$lines",
      data = mapOf("metric" to "sleep", "totalMinutes" to total, "sessions" to items),
    )
  }

  private suspend fun readExercise(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val all = readAllRecords(client, range, ExerciseSessionRecord::class)
    val sessions = all.takeLast(MAX_SESSIONS)
    if (sessions.isEmpty()) {
      return PhoneToolResult.Success(text = "No exercise sessions ($period).", data = mapOf("metric" to "exercise", "sessions" to emptyList<Any>()))
    }
    val items = sessions.map { session ->
      mapOf(
        "type" to exerciseTypeName(session.exerciseType),
        "title" to session.title,
        "start" to ToolArgs.formatIso(session.startTime.toEpochMilli()),
        "end" to ToolArgs.formatIso(session.endTime.toEpochMilli()),
        "minutes" to Duration.between(session.startTime, session.endTime).toMinutes(),
        "source" to session.metadata.dataOrigin.packageName,
      )
    }
    val total = all.sumOf { Duration.between(it.startTime, it.endTime).toMinutes() }
    val lines = sessions.zip(items).joinToString("\n") { (session, item) ->
      val title = session.title?.takeIf { it.isNotBlank() }?.let { " \"${it.take(80)}\"" } ?: ""
      "- ${formatDateTime(session.startTime.toEpochMilli())}: ${item["type"]}$title, ${formatMinutes(item["minutes"] as Long)}"
    }
    return PhoneToolResult.Success(
      text = "Exercise ($period): ${all.size} session(s), ${formatMinutes(total)} total.${shownNote(sessions.size, all.size)}\n$lines",
      data = mapOf("metric" to "exercise", "totalMinutes" to total, "sessions" to items),
    )
  }

  /** Every record in the range, oldest first, following page tokens (capped so a huge history can't stall the tool). */
  private suspend fun <T : Record> readAllRecords(client: HealthConnectClient, range: TimeRangeFilter, type: KClass<T>): List<T> {
    val records = mutableListOf<T>()
    var pageToken: String? = null
    do {
      val response = client.readRecords(
        ReadRecordsRequest(type, range, ascendingOrder = true, pageSize = PAGE_SIZE, pageToken = pageToken),
      )
      records += response.records
      pageToken = response.pageToken
    } while (pageToken != null && records.size < MAX_RECORDS)
    return records
  }

  private fun shownNote(shown: Int, total: Int): String =
    if (shown < total) " Showing the latest $shown." else ""

  private suspend fun readWeight(client: HealthConnectClient, range: TimeRangeFilter, period: String): PhoneToolResult {
    val latest = client.readRecords(
      ReadRecordsRequest(WeightRecord::class, range, ascendingOrder = false, pageSize = 1),
    ).records.firstOrNull()
      ?: return PhoneToolResult.Success(text = "No weight recorded ($period).", data = mapOf("metric" to "weight"))
    val kg = latest.weight.inKilograms
    val lb = latest.weight.inPounds
    return PhoneToolResult.Success(
      text = String.format(
        Locale.US,
        "Latest weight (%s): %.1f kg (%.1f lb), recorded %s.",
        period,
        kg,
        lb,
        formatDateTime(latest.time.toEpochMilli()),
      ),
      data = mapOf(
        "metric" to "weight",
        "kilograms" to (kg * 10).roundToInt() / 10.0,
        "recordedAt" to ToolArgs.formatIso(latest.time.toEpochMilli()),
        "source" to latest.metadata.dataOrigin.packageName,
      ),
    )
  }

  companion object {
    private const val HEALTH_TIMEOUT_MS = 20_000L
    private const val MAX_SESSIONS = 60
    private const val PAGE_SIZE = 500
    private const val MAX_RECORDS = 5_000
    private const val PROVIDER_PACKAGE = "com.google.android.apps.healthdata"

    private val METRIC_RECORDS: Map<String, KClass<out Record>> = linkedMapOf(
      "steps" to StepsRecord::class,
      "sleep" to SleepSessionRecord::class,
      "heart_rate" to HeartRateRecord::class,
      "distance" to DistanceRecord::class,
      "active_calories" to ActiveCaloriesBurnedRecord::class,
      "exercise" to ExerciseSessionRecord::class,
      "weight" to WeightRecord::class,
    )

    private val METRIC_LABELS = mapOf(
      "steps" to "steps",
      "sleep" to "sleep",
      "heart_rate" to "heart rate",
      "distance" to "distance",
      "active_calories" to "active calories burned",
      "exercise" to "exercise",
      "weight" to "weight",
    )

    /** Every READ_* health permission Pulpo declares; `health` counts as granted only when all are. */
    val READ_PERMISSIONS: Set<String>
      get() = METRIC_RECORDS.values.map { HealthPermission.getReadPermission(it) }.toSet()

    /** Health Connect needs Android 9+; the client library itself is only loaded past this check. */
    fun sdkStatus(context: Context): Int {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return HealthConnectClient.SDK_UNAVAILABLE
      return runCatching { HealthConnectClient.getSdkStatus(context, PROVIDER_PACKAGE) }
        .getOrDefault(HealthConnectClient.SDK_UNAVAILABLE)
    }

    fun grantedReadPermissions(context: Context): Set<String> {
      if (sdkStatus(context) != HealthConnectClient.SDK_AVAILABLE) return emptySet()
      return runCatching {
        runBlocking {
          withTimeout(5_000) { HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions() }
        }
      }.getOrDefault(emptySet()).intersect(READ_PERMISSIONS)
    }

    /** Where to send the user to manage Pulpo's health access, or install/update Health Connect. */
    fun settingsIntents(context: Context): List<Intent> = buildList {
      when (sdkStatus(context)) {
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> {
          add(
            Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$PROVIDER_PACKAGE&url=healthconnect%3A%2F%2Fonboarding"))
              .setPackage("com.android.vending")
              .putExtra("overlay", true)
              .putExtra("callerId", context.packageName),
          )
          add(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$PROVIDER_PACKAGE")))
        }
        HealthConnectClient.SDK_AVAILABLE -> {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            add(
              Intent("android.health.connect.action.MANAGE_HEALTH_PERMISSIONS")
                .putExtra(Intent.EXTRA_PACKAGE_NAME, context.packageName),
            )
          }
          add(Intent(HealthConnectClient.ACTION_HEALTH_CONNECT_SETTINGS))
        }
        else -> Unit
      }
    }

    private fun formatDateTime(epochMillis: Long): String =
      DateTimeFormatter.ofPattern("EEE MMM d, h:mm a", Locale.getDefault())
        .format(Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()))

    private fun formatMinutes(minutes: Long): String {
      val h = minutes / 60
      val m = minutes % 60
      return if (h > 0) "${h}h ${m}m" else "${m}m"
    }

    private fun exerciseTypeName(type: Int): String = when (type) {
      ExerciseSessionRecord.EXERCISE_TYPE_RUNNING -> "running"
      ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL -> "treadmill running"
      ExerciseSessionRecord.EXERCISE_TYPE_WALKING -> "walking"
      ExerciseSessionRecord.EXERCISE_TYPE_HIKING -> "hiking"
      ExerciseSessionRecord.EXERCISE_TYPE_BIKING -> "cycling"
      ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY -> "stationary cycling"
      ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL -> "pool swimming"
      ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER -> "open water swimming"
      ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING -> "strength training"
      ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING -> "weightlifting"
      ExerciseSessionRecord.EXERCISE_TYPE_YOGA -> "yoga"
      ExerciseSessionRecord.EXERCISE_TYPE_PILATES -> "pilates"
      ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> "HIIT"
      ExerciseSessionRecord.EXERCISE_TYPE_ELLIPTICAL -> "elliptical"
      ExerciseSessionRecord.EXERCISE_TYPE_ROWING_MACHINE -> "rowing machine"
      ExerciseSessionRecord.EXERCISE_TYPE_ROWING -> "rowing"
      ExerciseSessionRecord.EXERCISE_TYPE_STAIR_CLIMBING -> "stair climbing"
      ExerciseSessionRecord.EXERCISE_TYPE_DANCING -> "dancing"
      ExerciseSessionRecord.EXERCISE_TYPE_TENNIS -> "tennis"
      ExerciseSessionRecord.EXERCISE_TYPE_SOCCER -> "soccer"
      ExerciseSessionRecord.EXERCISE_TYPE_BASKETBALL -> "basketball"
      ExerciseSessionRecord.EXERCISE_TYPE_GOLF -> "golf"
      ExerciseSessionRecord.EXERCISE_TYPE_MARTIAL_ARTS -> "martial arts"
      ExerciseSessionRecord.EXERCISE_TYPE_CALISTHENICS -> "calisthenics"
      ExerciseSessionRecord.EXERCISE_TYPE_STRETCHING -> "stretching"
      else -> "workout"
    }
  }
}

/**
 * Health Connect's permission request as an Expo activity-result contract. The input is the set of
 * permissions to ask for; the output is the set the user granted.
 */
class HealthPermissionsContract : AppContextActivityResultContract<HashSet<String>, Set<String>> {
  private val contract by lazy { PermissionController.createRequestPermissionResultContract() }

  override fun createIntent(context: Context, input: HashSet<String>): Intent =
    contract.createIntent(context, input)

  override fun parseResult(input: HashSet<String>, resultCode: Int, intent: Intent?): Set<String> =
    contract.parseResult(resultCode, intent)
}
