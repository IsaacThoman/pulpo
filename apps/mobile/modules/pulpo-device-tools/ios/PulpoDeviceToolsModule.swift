import AVFoundation
import Contacts
import ContactsUI
import CoreLocation
import EventKit
import ExpoModulesCore
import Foundation
import UIKit

@MainActor
private final class OneShotLocationBridge: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private var authContinuation: CheckedContinuation<CLAuthorizationStatus, Never>?
  private var locationContinuation: CheckedContinuation<CLLocation?, Never>?

  override init() {
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
  }

  func currentAuthorizationStatus() -> CLAuthorizationStatus {
    manager.authorizationStatus
  }

  func requestWhenInUseAuthorization() async -> CLAuthorizationStatus {
    let current = manager.authorizationStatus
    if current != .notDetermined {
      return current
    }
    return await withCheckedContinuation { continuation in
      self.authContinuation = continuation
      self.manager.requestWhenInUseAuthorization()
    }
  }

  func fetchLocation() async -> CLLocation? {
    if let existing = manager.location, abs(existing.timestamp.timeIntervalSinceNow) < 60 {
      return existing
    }
    return await withCheckedContinuation { continuation in
      self.locationContinuation = continuation
      self.manager.requestLocation()
      Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: 5_000_000_000)
        if let pending = self?.locationContinuation {
          self?.locationContinuation = nil
          pending.resume(returning: self?.manager.location)
        }
      }
    }
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let status = manager.authorizationStatus
    Task { @MainActor [weak self] in
      guard let self, status != .notDetermined, let cont = self.authContinuation else { return }
      self.authContinuation = nil
      cont.resume(returning: status)
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    let latest = locations.last
    Task { @MainActor [weak self] in
      guard let self, let cont = self.locationContinuation else { return }
      self.locationContinuation = nil
      cont.resume(returning: latest)
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    Task { @MainActor [weak self] in
      guard let self, let cont = self.locationContinuation else { return }
      self.locationContinuation = nil
      cont.resume(returning: self.manager.location)
    }
  }
}

/// Presents native sheets (share sheet, new-contact editor) over whatever Pulpo is showing.
@MainActor
private enum PulpoPresenter {
  /// Kept alive while the new-contact editor is on screen (the controller holds its delegate weakly).
  static var contactEditorDelegate: ContactEditorDelegate?

  static func foregroundScene() -> UIWindowScene? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
  }

  static func topViewController() -> UIViewController? {
    guard let scene = foregroundScene() else { return nil }
    let window = scene.windows.first { $0.isKeyWindow } ?? scene.windows.first
    var controller = window?.rootViewController
    while let presented = controller?.presentedViewController, !presented.isBeingDismissed {
      controller = presented
    }
    return controller
  }

  /// Returns false when Pulpo is not in the foreground or UIKit refused the presentation.
  static func present(_ controller: UIViewController) -> Bool {
    guard let top = topViewController() else { return false }
    if let popover = controller.popoverPresentationController {
      popover.sourceView = top.view
      popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
      popover.permittedArrowDirections = []
    }
    top.present(controller, animated: true)
    // UIKit links the controllers synchronously; nothing is linked when it refuses (e.g. mid-transition).
    return top.presentedViewController === controller || controller.presentingViewController != nil || controller.isBeingPresented
  }
}

@MainActor
private final class ContactEditorDelegate: NSObject, CNContactViewControllerDelegate {
  // Called on the main thread when the user taps Done or Cancel; the editor doesn't dismiss itself.
  nonisolated func contactViewController(_ viewController: CNContactViewController, didCompleteWith contact: CNContact?) {
    MainActor.assumeIsolated {
      let presented: UIViewController = viewController.navigationController ?? viewController
      presented.dismiss(animated: true)
      PulpoPresenter.contactEditorDelegate = nil
    }
  }
}

private final class CachedDateFormatters: @unchecked Sendable {
  static let shared = CachedDateFormatters()

  private let lock = NSLock()
  private let isoWithFraction: ISO8601DateFormatter
  private let iso: ISO8601DateFormatter
  private let localDateTime: DateFormatter
  private let dateOnly: DateFormatter
  private let isoOutput: ISO8601DateFormatter

  private init() {
    let isoWithFraction = ISO8601DateFormatter()
    isoWithFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    self.isoWithFraction = isoWithFraction

    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime]
    self.iso = iso

    let posixLocale = Locale(identifier: "en_US_POSIX")

    let localDateTime = DateFormatter()
    localDateTime.locale = posixLocale
    localDateTime.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
    self.localDateTime = localDateTime

    let dateOnly = DateFormatter()
    dateOnly.locale = posixLocale
    dateOnly.dateFormat = "yyyy-MM-dd"
    self.dateOnly = dateOnly

    let isoOutput = ISO8601DateFormatter()
    isoOutput.formatOptions = [.withInternetDateTime]
    self.isoOutput = isoOutput
  }

  func parse(_ raw: String) -> Date? {
    lock.lock()
    defer { lock.unlock() }
    if let date = isoWithFraction.date(from: raw) { return date }
    if let date = iso.date(from: raw) { return date }
    let currentTimeZone = TimeZone.current
    if localDateTime.timeZone != currentTimeZone {
      localDateTime.timeZone = currentTimeZone
      dateOnly.timeZone = currentTimeZone
    }
    if let date = localDateTime.date(from: raw) { return date }
    return dateOnly.date(from: raw)
  }

  func formatIso(_ date: Date) -> String {
    lock.lock()
    defer { lock.unlock() }
    let currentTimeZone = TimeZone.current
    if isoOutput.timeZone != currentTimeZone {
      isoOutput.timeZone = currentTimeZone
    }
    return isoOutput.string(from: date)
  }
}

public final class PulpoDeviceToolsModule: Module {
  private let eventStore = EKEventStore()
  private let contactStore = CNContactStore()

  public func definition() -> ModuleDefinition {
    Name("PulpoDeviceTools")

    AsyncFunction("executeTool") { (tool: String, args: [String: Any]) async -> [String: Any] in
      await self.dispatch(tool: tool, args: args)
    }

    AsyncFunction("getCapabilityStatuses") { () async -> [String: [String: Any]] in
      await self.capabilityStatuses()
    }

    AsyncFunction("requestCapabilityPermission") { (capability: String) async -> String in
      await self.requestPermission(for: capability)
    }

    AsyncFunction("isDeviceLocked") { () async -> Bool in
      await MainActor.run {
        !UIApplication.shared.isProtectedDataAvailable
      }
    }

    AsyncFunction("openSystemPermissionSettings") { (_: String?) async in
      await MainActor.run {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
      }
    }
  }

  // MARK: - Tool Dispatch

  private func dispatch(tool: String, args: [String: Any]) async -> [String: Any] {
    switch tool {
    case "calendar_list_events":
      return listCalendarEvents(args: args)
    case "calendar_create_event":
      return createCalendarEvent(args: args)
    case "calendar_update_event":
      return updateCalendarEvent(args: args)
    case "calendar_delete_event":
      return deleteCalendarEvent(args: args)
    case "reminders_list":
      return await listReminders(args: args)
    case "reminders_create":
      return createReminder(args: args)
    case "reminders_complete":
      return completeReminder(args: args)
    case "reminders_delete":
      return deleteReminder(args: args)
    case "contacts_search":
      return searchContacts(args: args)
    case "device_status":
      return await getDeviceStatus()
    case "device_control":
      return await controlDevice(args: args)
    case "location_get":
      return await getLocation(args: args)
    case "clipboard_read":
      return await readClipboard()
    case "clipboard_write":
      return await writeClipboard(args: args)
    case "maps_navigate":
      return await mapsNavigate(args: args)
    case "call_prepare":
      return await callPrepare(args: args)
    case "message_draft":
      return await messageDraft(args: args)
    case "open_url":
      return await openUrl(args: args)
    case "app_open":
      return await openApp(args: args)
    case "custom_shortcut_run":
      return await runCustomShortcut(args: args)
    case "call_start":
      return await callStart(args: args)
    case "share_text":
      return await shareText(args: args)
    case "contacts_add":
      return await addContact(args: args)
    case "media_play":
      return await mediaPlay(args: args)
    case "alarm_set", "timer_set", "alarms_open", "timers_open":
      return fail(code: "unsupported", message: "Clock alarms and timers are not exposed via public APIs on iOS.")
    case "camera_open", "settings_panel", "health_read", "screen_time_read", "notifications_read":
      return fail(code: "unsupported", message: "\(tool) is only available on Android.")
    default:
      return fail(code: "unsupported", message: "Unknown or unsupported phone tool: \(tool)")
    }
  }

  // MARK: - Permissions

  private func capabilityStatuses() async -> [String: [String: Any]] {
    let calendarPerm = mapEventKitStatus(EKEventStore.authorizationStatus(for: .event))
    let remindersPerm = mapEventKitStatus(EKEventStore.authorizationStatus(for: .reminder))
    let contactsPerm = mapContactsStatus(CNContactStore.authorizationStatus(for: .contacts))
    let locationPerm = await MainActor.run { () -> String in
      let bridge = OneShotLocationBridge()
      return Self.mapLocationStatus(bridge.currentAuthorizationStatus())
    }

    return [
      "calendar": ["supported": true, "permission": calendarPerm],
      "reminders": ["supported": true, "permission": remindersPerm],
      "clock": ["supported": false, "permission": "not_required"],
      "contacts": ["supported": true, "permission": contactsPerm],
      "location": ["supported": true, "permission": locationPerm],
      "device": ["supported": true, "permission": locationPerm],
      "clipboard": ["supported": true, "permission": "not_required"],
      "actions": ["supported": true, "permission": "not_required"],
      "shortcuts": ["supported": true, "permission": "not_required"],
      "dnd": ["supported": false, "permission": "not_required"],
      "notifications": ["supported": false, "permission": "not_required"],
      // iOS always asks the user before a call starts, so placing one needs no permission.
      "calls": ["supported": true, "permission": "not_required"],
      "media": ["supported": true, "permission": "not_required"],
      "write_settings": ["supported": false, "permission": "not_required"],
      "health": ["supported": false, "permission": "not_required"],
      "screen_time": ["supported": false, "permission": "not_required"],
      "notification_access": ["supported": false, "permission": "not_required"],
      "smart_home": ["supported": true, "permission": "not_required"],
      "sms_calls": ["supported": false, "permission": "not_required"],
      "screen_control": ["supported": false, "permission": "not_required"],
    ]
  }

  private func requestPermission(for capability: String) async -> String {
    switch capability {
    case "calendar":
      do {
        let granted = try await eventStore.requestFullAccessToEvents()
        return granted ? "granted" : "denied"
      } catch {
        return "denied"
      }
    case "reminders":
      do {
        let granted = try await eventStore.requestFullAccessToReminders()
        return granted ? "granted" : "denied"
      } catch {
        return "denied"
      }
    case "contacts":
      do {
        let granted = try await contactStore.requestAccess(for: .contacts)
        return granted ? "granted" : "denied"
      } catch {
        return "denied"
      }
    case "location", "device":
      let status = await MainActor.run { () -> OneShotLocationBridge in
        OneShotLocationBridge()
      }
      let result = await status.requestWhenInUseAuthorization()
      return Self.mapLocationStatus(result) == "granted" ? "granted" : "denied"
    case "clipboard", "actions", "shortcuts", "calls", "media":
      return "not_required"
    default:
      return "denied"
    }
  }

  private func mapEventKitStatus(_ status: EKAuthorizationStatus) -> String {
    switch status {
    case .fullAccess, .authorized:
      return "granted"
    case .notDetermined:
      return "undetermined"
    case .denied, .restricted, .writeOnly:
      return "denied"
    @unknown default:
      return "denied"
    }
  }

  private func mapContactsStatus(_ status: CNAuthorizationStatus) -> String {
    switch status {
    case .authorized, .limited:
      return "granted"
    case .notDetermined:
      return "undetermined"
    case .denied, .restricted:
      return "denied"
    @unknown default:
      return "denied"
    }
  }

  private static func mapLocationStatus(_ status: CLAuthorizationStatus) -> String {
    switch status {
    case .authorizedAlways, .authorizedWhenInUse:
      return "granted"
    case .notDetermined:
      return "undetermined"
    case .denied, .restricted:
      return "denied"
    @unknown default:
      return "denied"
    }
  }

  private func hasCalendarAccess() -> Bool {
    let status = EKEventStore.authorizationStatus(for: .event)
    return status == .fullAccess || status == .authorized
  }

  private func hasRemindersAccess() -> Bool {
    let status = EKEventStore.authorizationStatus(for: .reminder)
    return status == .fullAccess || status == .authorized
  }

  private func hasContactsAccess() -> Bool {
    let status = CNContactStore.authorizationStatus(for: .contacts)
    return status == .authorized || status == .limited
  }

  // MARK: - Calendar

  private func listCalendarEvents(args: [String: Any]) -> [String: Any] {
    guard hasCalendarAccess() else {
      return fail(code: "permission_denied", message: "Calendar permission is required.")
    }

    let now = Date()
    let start = parseDate(args["startIso"] ?? args["start"] ?? args["startDate"] ?? args["from"]) ?? now
    let end = parseDate(args["endIso"] ?? args["end"] ?? args["endDate"] ?? args["to"]) ?? start.addingTimeInterval(7 * 24 * 60 * 60)
    guard end >= start else {
      return fail(code: "invalid_arguments", message: "End date must be after start date.")
    }

    let queryFilter = stringArg(args, keys: ["query", "search"])?.lowercased()
    let limit = min(max(intArg(args, keys: ["limit"]) ?? 25, 1), 50)
    let calendarId = stringArg(args, keys: ["calendarId"])
    let calendars: [EKCalendar]? = calendarId.flatMap { id in
      eventStore.calendars(for: .event).filter { $0.calendarIdentifier == id }
    }

    let predicate = eventStore.predicateForEvents(withStart: start, end: end, calendars: calendars)
    let matched = eventStore.events(matching: predicate)
      .sorted { $0.startDate < $1.startDate }
      .filter { event in
        guard let filter = queryFilter else { return true }
        let titleMatch = (event.title ?? "").lowercased().contains(filter)
        let locMatch = (event.location ?? "").lowercased().contains(filter)
        let notesMatch = (event.notes ?? "").lowercased().contains(filter)
        return titleMatch || locMatch || notesMatch
      }
      .prefix(limit)

    let serialized: [[String: Any]] = matched.map { event in
      var item: [String: Any] = [
        "id": event.eventIdentifier ?? "",
        "calendarId": event.calendar.calendarIdentifier,
        "calendarName": event.calendar.title,
        "title": event.title ?? "(Untitled event)",
        "start": formatIso(event.startDate),
        "end": formatIso(event.endDate),
        "allDay": event.isAllDay,
      ]
      if let location = event.location, !location.isEmpty { item["location"] = location }
      if let notes = event.notes, !notes.isEmpty { item["description"] = String(notes.prefix(500)) }
      return item
    }

    let text: String
    if serialized.isEmpty {
      text = "No calendar events found between \(formatIso(start)) and \(formatIso(end))."
    } else {
      let lines = serialized.map { item -> String in
        let loc = (item["location"] as? String).map { " @ \($0)" } ?? ""
        return "- \(item["title"] ?? "") (\(item["start"] ?? "") to \(item["end"] ?? ""))\(loc) [id=\(item["id"] ?? "")]"
      }
      text = "Found \(serialized.count) calendar event(s):\n" + lines.joined(separator: "\n")
    }

    return ok(text: text, data: ["events": serialized, "count": serialized.count])
  }

  private func createCalendarEvent(args: [String: Any]) -> [String: Any] {
    guard hasCalendarAccess() else {
      return fail(code: "permission_denied", message: "Calendar permission is required.")
    }

    guard let title = stringArg(args, keys: ["title", "summary"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: title.")
    }
    guard let start = parseDate(args["startIso"] ?? args["start"] ?? args["startDate"]) else {
      return fail(code: "invalid_arguments", message: "Missing or invalid ISO-8601 start date.")
    }
    let allDay = boolArg(args, keys: ["allDay"]) ?? false
    let defaultDuration: TimeInterval = allDay ? 24 * 60 * 60 : 60 * 60
    let end = parseDate(args["endIso"] ?? args["end"] ?? args["endDate"]) ?? start.addingTimeInterval(defaultDuration)
    guard end >= start else {
      return fail(code: "invalid_arguments", message: "End date must be after start date.")
    }

    let event = EKEvent(eventStore: eventStore)
    event.title = title
    event.startDate = start
    event.endDate = end
    event.isAllDay = allDay
    event.location = stringArg(args, keys: ["location"])
    event.notes = stringArg(args, keys: ["description", "notes"])

    if let calId = stringArg(args, keys: ["calendarId"]),
       let cal = eventStore.calendars(for: .event).first(where: { $0.calendarIdentifier == calId }) {
      event.calendar = cal
    } else if let defaultCal = eventStore.defaultCalendarForNewEvents {
      event.calendar = defaultCal
    } else {
      return fail(code: "unavailable", message: "No writable calendar found on this device.")
    }

    do {
      try eventStore.save(event, span: .thisEvent)
      var data: [String: Any] = [
        "id": event.eventIdentifier ?? "",
        "calendarId": event.calendar.calendarIdentifier,
        "title": title,
        "start": formatIso(start),
        "end": formatIso(end),
        "allDay": allDay,
      ]
      if let location = event.location { data["location"] = location }
      return ok(
        text: "Created calendar event \"\(title)\" (\(formatIso(start)) to \(formatIso(end))).",
        data: data
      )
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }
  }

  private func updateCalendarEvent(args: [String: Any]) -> [String: Any] {
    guard hasCalendarAccess() else {
      return fail(code: "permission_denied", message: "Calendar permission is required.")
    }
    guard let eventId = stringArg(args, keys: ["eventId", "id"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: eventId.")
    }
    guard let event = eventStore.event(withIdentifier: eventId) else {
      return fail(code: "not_found", message: "Calendar event \(eventId) was not found.")
    }

    if let title = stringArg(args, keys: ["title", "summary"]) { event.title = title }
    if let start = parseDate(args["startIso"] ?? args["start"] ?? args["startDate"]) { event.startDate = start }
    if let end = parseDate(args["endIso"] ?? args["end"] ?? args["endDate"]) { event.endDate = end }
    if let allDay = boolArg(args, keys: ["allDay"]) { event.isAllDay = allDay }
    if args.keys.contains("location") { event.location = args["location"] as? String }
    if args.keys.contains("description") || args.keys.contains("notes") {
      event.notes = (args["description"] ?? args["notes"]) as? String
    }

    do {
      try eventStore.save(event, span: .thisEvent)
      return ok(text: "Updated calendar event \(eventId).", data: ["id": eventId, "updated": true])
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }
  }

  private func deleteCalendarEvent(args: [String: Any]) -> [String: Any] {
    guard hasCalendarAccess() else {
      return fail(code: "permission_denied", message: "Calendar permission is required.")
    }
    guard let eventId = stringArg(args, keys: ["eventId", "id"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: eventId.")
    }
    guard let event = eventStore.event(withIdentifier: eventId) else {
      return fail(code: "not_found", message: "Calendar event \(eventId) was not found.")
    }

    do {
      try eventStore.remove(event, span: .thisEvent)
      return ok(text: "Deleted calendar event \(eventId).", data: ["id": eventId, "deleted": true])
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }
  }

  // MARK: - Reminders

  private func listReminders(args: [String: Any]) async -> [String: Any] {
    guard hasRemindersAccess() else {
      return fail(code: "permission_denied", message: "Reminders permission is required.")
    }

    let includeCompleted = boolArg(args, keys: ["includeCompleted"]) ?? false
    let limit = min(max(intArg(args, keys: ["limit"]) ?? 50, 1), 100)

    let predicate = includeCompleted
      ? eventStore.predicateForReminders(in: nil)
      : eventStore.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)

    let fetched: [EKReminder] = await withCheckedContinuation { continuation in
      eventStore.fetchReminders(matching: predicate) { reminders in
        continuation.resume(returning: reminders ?? [])
      }
    }

    let items: [[String: Any]] = fetched.prefix(limit).map { reminder in
      var entry: [String: Any] = [
        "id": reminder.calendarItemIdentifier,
        "title": reminder.title ?? "(Untitled reminder)",
        "completed": reminder.isCompleted,
      ]
      if let notes = reminder.notes, !notes.isEmpty { entry["notes"] = notes }
      if let components = reminder.dueDateComponents,
         let dueDate = Calendar.current.date(from: components) {
        entry["dueAt"] = formatIso(dueDate)
      }
      return entry
    }

    let text: String
    if items.isEmpty {
      text = "No reminders found."
    } else {
      let lines = items.map { item -> String in
        let done = (item["completed"] as? Bool == true) ? "[done] " : ""
        let due = (item["dueAt"] as? String).map { " (due \($0))" } ?? ""
        return "- \(done)\(item["title"] ?? "")\(due) [id=\(item["id"] ?? "")]"
      }
      text = "Found \(items.count) reminder(s):\n" + lines.joined(separator: "\n")
    }

    return ok(text: text, data: ["reminders": items, "count": items.count])
  }

  private func createReminder(args: [String: Any]) -> [String: Any] {
    guard hasRemindersAccess() else {
      return fail(code: "permission_denied", message: "Reminders permission is required.")
    }
    guard let title = stringArg(args, keys: ["title", "text"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: title.")
    }
    guard let defaultCalendar = eventStore.defaultCalendarForNewReminders() else {
      return fail(code: "unavailable", message: "No default reminders list is available on this device.")
    }

    let reminder = EKReminder(eventStore: eventStore)
    reminder.calendar = defaultCalendar
    reminder.title = title
    reminder.notes = stringArg(args, keys: ["notes", "description"])

    var dueIso: String?
    if let rawDue = args["dueIso"] ?? args["dueAt"] ?? args["dueDate"] ?? args["due"] {
      guard let dueDate = parseDate(rawDue) else {
        return fail(code: "invalid_arguments", message: "Invalid ISO-8601 due date.")
      }
      reminder.dueDateComponents = Calendar.current.dateComponents(
        [.year, .month, .day, .hour, .minute, .second],
        from: dueDate
      )
      reminder.addAlarm(EKAlarm(absoluteDate: dueDate))
      dueIso = formatIso(dueDate)
    }

    do {
      try eventStore.save(reminder, commit: true)
      var data: [String: Any] = [
        "id": reminder.calendarItemIdentifier,
        "title": title,
        "completed": false,
      ]
      if let notes = reminder.notes { data["notes"] = notes }
      if let dueIso { data["dueAt"] = dueIso }
      let dueSuffix = dueIso.map { " for \($0)" } ?? ""
      return ok(text: "Created reminder \"\(title)\"\(dueSuffix).", data: data)
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }
  }

  private func completeReminder(args: [String: Any]) -> [String: Any] {
    guard hasRemindersAccess() else {
      return fail(code: "permission_denied", message: "Reminders permission is required.")
    }
    guard let id = stringArg(args, keys: ["reminderId", "id"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: reminderId.")
    }
    let completed = boolArg(args, keys: ["completed"]) ?? true
    guard let reminder = eventStore.calendarItem(withIdentifier: id) as? EKReminder else {
      return fail(code: "not_found", message: "Reminder \(id) was not found.")
    }

    reminder.isCompleted = completed
    do {
      try eventStore.save(reminder, commit: true)
      return ok(
        text: "Marked reminder \"\(reminder.title ?? id)\" as \(completed ? "completed" : "incomplete").",
        data: ["id": id, "completed": completed]
      )
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }
  }

  private func deleteReminder(args: [String: Any]) -> [String: Any] {
    guard hasRemindersAccess() else {
      return fail(code: "permission_denied", message: "Reminders permission is required.")
    }
    guard let id = stringArg(args, keys: ["reminderId", "id"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: reminderId.")
    }
    guard let reminder = eventStore.calendarItem(withIdentifier: id) as? EKReminder else {
      return fail(code: "not_found", message: "Reminder \(id) was not found.")
    }

    let title = reminder.title ?? id
    do {
      try eventStore.remove(reminder, commit: true)
      return ok(text: "Deleted reminder \"\(title)\".", data: ["id": id, "deleted": true])
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }
  }

  // MARK: - Contacts

  private func searchContacts(args: [String: Any]) -> [String: Any] {
    guard hasContactsAccess() else {
      return fail(code: "permission_denied", message: "Contacts permission is required.")
    }
    guard let query = stringArg(args, keys: ["query", "name", "search"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: query.")
    }
    let limit = min(max(intArg(args, keys: ["limit"]) ?? 20, 1), 20)

    let keys: [CNKeyDescriptor] = [
      CNContactIdentifierKey as CNKeyDescriptor,
      CNContactGivenNameKey as CNKeyDescriptor,
      CNContactFamilyNameKey as CNKeyDescriptor,
      CNContactOrganizationNameKey as CNKeyDescriptor,
      CNContactPhoneNumbersKey as CNKeyDescriptor,
      CNContactEmailAddressesKey as CNKeyDescriptor,
    ]

    func displayName(for contact: CNContact) -> String {
      [contact.givenName, contact.familyName]
        .filter { !$0.isEmpty }
        .joined(separator: " ")
        .ifEmpty(contact.organizationName)
    }

    func serialize(_ contact: CNContact, fullName: String? = nil) -> [String: Any] {
      let name = fullName ?? displayName(for: contact)
      return [
        "id": contact.identifier,
        "name": name.isEmpty ? "(No name)" : name,
        "phones": contact.phoneNumbers.map { $0.value.stringValue },
        "emails": contact.emailAddresses.map { $0.value as String },
      ]
    }

    var results: [[String: Any]] = []
    let hasDigits = query.unicodeScalars.contains { CharacterSet.decimalDigits.contains($0) }
    let hasLetters = query.unicodeScalars.contains { CharacterSet.letters.contains($0) }
    let indexedPredicate: NSPredicate
    if query.contains("@") {
      indexedPredicate = CNContact.predicateForContacts(matchingEmailAddress: query)
    } else if hasDigits && !hasLetters {
      indexedPredicate = CNContact.predicateForContacts(matching: CNPhoneNumber(stringValue: query))
    } else {
      indexedPredicate = CNContact.predicateForContacts(matchingName: query)
    }

    do {
      let indexedRequest = CNContactFetchRequest(keysToFetch: keys)
      indexedRequest.predicate = indexedPredicate
      indexedRequest.sortOrder = .userDefault
      try contactStore.enumerateContacts(with: indexedRequest) { contact, stop in
        results.append(serialize(contact))
        if results.count >= limit {
          stop.pointee = true
        }
      }

      // Fall back to substring scanning when the indexed lookup yields no matches
      // (e.g. partial email domains, partial phone suffixes, or mid-word substrings).
      if results.isEmpty {
        let fallbackRequest = CNContactFetchRequest(keysToFetch: keys)
        fallbackRequest.sortOrder = .userDefault
        try contactStore.enumerateContacts(with: fallbackRequest) { contact, stop in
          let fullName = displayName(for: contact)
          let matches = fullName.range(of: query, options: .caseInsensitive) != nil
            || contact.phoneNumbers.contains { $0.value.stringValue.range(of: query, options: .caseInsensitive) != nil }
            || contact.emailAddresses.contains { ($0.value as String).range(of: query, options: .caseInsensitive) != nil }

          if matches {
            results.append(serialize(contact, fullName: fullName))
            if results.count >= limit {
              stop.pointee = true
            }
          }
        }
      }
    } catch {
      return fail(code: "execution_failed", message: error.localizedDescription)
    }

    let text: String
    if results.isEmpty {
      text = "No contacts matched \"\(query)\"."
    } else {
      let lines = results.map { c -> String in
        var details: [String] = []
        if let phones = c["phones"] as? [String], !phones.isEmpty {
          details.append("phone: \(phones.joined(separator: ", "))")
        }
        if let emails = c["emails"] as? [String], !emails.isEmpty {
          details.append("email: \(emails.joined(separator: ", "))")
        }
        let suffix = details.isEmpty ? "" : " (\(details.joined(separator: "; ")))"
        return "- \(c["name"] ?? "")\(suffix)"
      }
      text = "Found \(results.count) contact(s):\n" + lines.joined(separator: "\n")
    }

    return ok(text: text, data: ["contacts": results, "count": results.count])
  }

  // MARK: - Device, Location & Clipboard

  private func getDeviceStatus() async -> [String: Any] {
    let info = await MainActor.run { () -> (Int, Bool, Int, Bool, Bool) in
      let device = UIDevice.current
      let wasMonitoring = device.isBatteryMonitoringEnabled
      device.isBatteryMonitoringEnabled = true
      let batteryLevel = device.batteryLevel >= 0 ? Int((device.batteryLevel * 100).rounded()) : -1
      let charging = device.batteryState == .charging || device.batteryState == .full
      if !wasMonitoring { device.isBatteryMonitoringEnabled = false }

      let volume = Int((AVAudioSession.sharedInstance().outputVolume * 100).rounded())
      let captureDevice = AVCaptureDevice.default(for: .video)
      let hasTorch = captureDevice?.hasTorch ?? false
      let torchOn = captureDevice?.torchMode == .on
      return (batteryLevel, charging, volume, hasTorch, torchOn)
    }

    let data: [String: Any] = [
      "batteryPercent": info.0,
      "charging": info.1,
      "volumes": ["media": info.2],
      "flashlightSupported": info.3,
      "flashlightOn": info.4,
    ]

    var summary = "Battery: \(info.0 >= 0 ? "\(info.0)%" : "unknown")"
    if info.1 { summary += " (charging)" }
    summary += " | Media volume: \(info.2)%"
    if info.3 { summary += " | Flashlight: \(info.4 ? "on" : "off")" }
    return ok(text: summary, data: data)
  }

  private func controlDevice(args: [String: Any]) async -> [String: Any] {
    guard let action = stringArg(args, keys: ["action", "control"])?.lowercased() else {
      return fail(code: "invalid_arguments", message: "Missing required argument: action.")
    }

    switch action {
    case "brightness":
      return await setBrightness(args: args)
    case "ringer":
      return fail(
        code: "unsupported",
        message: "iOS has no public API to change the ringer or silent mode. The user can switch it with the Action Button or Control Center."
      )
    case "auto_rotate":
      return fail(
        code: "unsupported",
        message: "iOS has no public API to change rotation lock. The user can toggle Orientation Lock in Control Center."
      )
    default:
      break
    }

    if action == "flashlight" || action == "torch" {
      guard let enabled = boolArg(args, keys: ["enabled", "on", "value"]) else {
        return fail(code: "invalid_arguments", message: "Missing required boolean argument: enabled.")
      }
      guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else {
        return fail(code: "unsupported", message: "This device does not have a controllable flashlight.")
      }
      do {
        try device.lockForConfiguration()
        device.torchMode = enabled ? .on : .off
        device.unlockForConfiguration()
        return ok(text: "Turned flashlight \(enabled ? "on" : "off").", data: ["enabled": enabled])
      } catch {
        return fail(code: "execution_failed", message: error.localizedDescription)
      }
    }

    return fail(code: "unsupported", message: "Device control action \"\(action)\" is not supported on iOS.")
  }

  private func setBrightness(args: [String: Any]) async -> [String: Any] {
    guard let rawLevel = doubleArg(args, keys: ["levelPercent", "percent", "level", "brightness"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: levelPercent (0-100).")
    }
    let percent = Int(min(max(rawLevel, 0), 100).rounded())
    let applied = await MainActor.run { () -> Bool in
      guard let screen = PulpoPresenter.foregroundScene()?.screen else { return false }
      screen.brightness = CGFloat(percent) / 100
      return true
    }
    guard applied else {
      return fail(code: "unavailable", message: "Pulpo must be open on screen to change the brightness.")
    }
    return ok(
      text: "Set screen brightness to \(percent)%. iOS may change it again when the phone locks or Auto-Brightness adjusts.",
      data: ["levelPercent": percent]
    )
  }

  private func getLocation(args: [String: Any]) async -> [String: Any] {
    let bridge = await MainActor.run { OneShotLocationBridge() }
    let status = await MainActor.run { bridge.currentAuthorizationStatus() }
    guard status == .authorizedWhenInUse || status == .authorizedAlways else {
      return fail(code: "permission_denied", message: "Location permission is required.")
    }

    guard let location = await bridge.fetchLocation() else {
      return fail(code: "unavailable", message: "Unable to determine device location right now.")
    }

    var address: String?
    let includeAddress = boolArg(args, keys: ["includeAddress"]) ?? true
    if includeAddress {
      let geocoder = CLGeocoder()
      if let placemark = try? await geocoder.reverseGeocodeLocation(location).first {
        let parts = [
          placemark.name,
          placemark.locality,
          placemark.administrativeArea,
          placemark.country,
        ].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        if !parts.isEmpty { address = parts.joined(separator: ", ") }
      }
    }

    var data: [String: Any] = [
      "latitude": location.coordinate.latitude,
      "longitude": location.coordinate.longitude,
      "accuracyMeters": location.horizontalAccuracy,
      "timestamp": formatIso(location.timestamp),
    ]
    if let address { data["address"] = address }

    var summary = String(
      format: "Location: %.5f, %.5f (±%.0fm)",
      location.coordinate.latitude,
      location.coordinate.longitude,
      max(0, location.horizontalAccuracy)
    )
    if let address { summary += " — \(address)" }
    return ok(text: summary, data: data)
  }

  private func readClipboard() async -> [String: Any] {
    let text = await MainActor.run { UIPasteboard.general.string ?? "" }
    return ok(
      text: text.isEmpty ? "Clipboard is empty." : text,
      data: ["text": text, "isEmpty": text.isEmpty]
    )
  }

  private func writeClipboard(args: [String: Any]) async -> [String: Any] {
    guard let text = (args["text"] ?? args["content"] ?? args["value"]) as? String else {
      return fail(code: "invalid_arguments", message: "Missing required argument: text.")
    }
    await MainActor.run {
      UIPasteboard.general.string = text
    }
    return ok(text: "Copied \(text.count) character(s) to clipboard.", data: ["length": text.count])
  }

  // MARK: - Actions & Shortcuts

  private func mapsNavigate(args: [String: Any]) async -> [String: Any] {
    let destination = stringArg(args, keys: ["destination", "query", "address"])
    let lat = doubleArg(args, keys: ["latitude", "lat"])
    let lng = doubleArg(args, keys: ["longitude", "lng", "lon"])
    let target = destination ?? (lat != nil && lng != nil ? "\(lat!),\(lng!)" : nil)
    guard let target else {
      return fail(code: "invalid_arguments", message: "Provide a destination or latitude and longitude.")
    }

    var components = URLComponents(string: "http://maps.apple.com/")
    var queryItems = [URLQueryItem(name: "daddr", value: target)]
    if let mode = stringArg(args, keys: ["mode", "travelMode"])?.lowercased() {
      let dirflg: String? = switch mode {
      case "w", "walk", "walking": "w"
      case "t", "transit", "public_transit": "r"
      case "d", "drive", "driving": "d"
      default: nil
      }
      if let dirflg { queryItems.append(URLQueryItem(name: "dirflg", value: dirflg)) }
    }
    components?.queryItems = queryItems
    guard let url = components?.url else {
      return fail(code: "invalid_arguments", message: "Invalid maps destination.")
    }

    let opened = await openExternalURL(url)
    return opened
      ? ok(text: "Opened Apple Maps directions to \"\(target)\".", data: ["destination": target, "url": url.absoluteString])
      : fail(code: "unavailable", message: "Unable to open Maps.")
  }

  private func callPrepare(args: [String: Any]) async -> [String: Any] {
    guard let rawPhone = stringArg(args, keys: ["phone", "number", "phoneNumber"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: phone.")
    }
    let allowed = CharacterSet(charactersIn: "0123456789+*#,")
    let sanitized = String(rawPhone.unicodeScalars.filter { allowed.contains($0) })
    guard !sanitized.isEmpty, let url = URL(string: "tel://\(sanitized)") else {
      return fail(code: "invalid_arguments", message: "Phone number contains no dialable digits.")
    }
    let opened = await openExternalURL(url)
    return opened
      ? ok(text: "Prepared phone call to \(sanitized).", data: ["phone": sanitized])
      : fail(code: "unavailable", message: "Phone calls are unavailable on this device.")
  }

  private func messageDraft(args: [String: Any]) async -> [String: Any] {
    guard let recipient = stringArg(args, keys: ["to", "recipient", "phone", "email"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: to.")
    }
    let channel = stringArg(args, keys: ["channel", "type"])?.lowercased()
      ?? (recipient.contains("@") ? "email" : "sms")
    let body = (args["body"] ?? args["message"] ?? args["text"]) as? String ?? ""
    let subject = stringArg(args, keys: ["subject"])

    var components = URLComponents()
    if channel == "email" || channel == "mail" {
      components.scheme = "mailto"
      components.path = recipient
      var items: [URLQueryItem] = []
      if let subject { items.append(URLQueryItem(name: "subject", value: subject)) }
      if !body.isEmpty { items.append(URLQueryItem(name: "body", value: body)) }
      if !items.isEmpty { components.queryItems = items }
    } else if channel == "sms" || channel == "text" || channel == "message" {
      components.scheme = "sms"
      components.path = recipient
      if !body.isEmpty {
        components.queryItems = [URLQueryItem(name: "body", value: body)]
      }
    } else {
      return fail(code: "invalid_arguments", message: "Unsupported message channel: \(channel).")
    }

    guard let url = components.url else {
      return fail(code: "invalid_arguments", message: "Could not build message draft URL.")
    }

    let opened = await openExternalURL(url)
    return opened
      ? ok(text: "Opened \(channel) draft to \(recipient).", data: ["channel": channel, "to": recipient])
      : fail(code: "unavailable", message: "No app is available to draft a \(channel) message.")
  }

  private func openUrl(args: [String: Any]) async -> [String: Any] {
    guard let rawUrl = stringArg(args, keys: ["url", "href"]),
          let url = URL(string: rawUrl),
          let scheme = url.scheme?.lowercased(),
          (scheme == "https" || scheme == "http"),
          url.host != nil else {
      return fail(code: "invalid_arguments", message: "Only valid http:// and https:// URLs are allowed.")
    }

    let opened = await openExternalURL(url)
    return opened
      ? ok(text: "Opened \(rawUrl).", data: ["url": rawUrl])
      : fail(code: "unavailable", message: "Unable to open URL.")
  }

  private func openApp(args: [String: Any]) async -> [String: Any] {
    guard let appKey = stringArg(args, keys: ["app", "name", "category"])?.lowercased() else {
      return fail(code: "invalid_arguments", message: "Missing required argument: app.")
    }

    let urlString: String? = switch appKey {
    case "maps": "maps://"
    case "calendar": "calshow://"
    case "email", "mail": "mailto:"
    case "messages", "sms": "sms:"
    case "phone", "dialer": "tel:"
    case "music": "music://"
    case "shortcuts": "shortcuts://"
    case "settings": UIApplication.openSettingsURLString
    default: nil
    }

    guard let urlString, let url = URL(string: urlString) else {
      return fail(code: "unsupported", message: "Opening \"\(appKey)\" is not supported on iOS.")
    }

    let opened = await openExternalURL(url)
    return opened
      ? ok(text: "Opened \(appKey).", data: ["app": appKey])
      : fail(code: "unavailable", message: "Unable to open \(appKey).")
  }

  private func runCustomShortcut(args: [String: Any]) async -> [String: Any] {
    guard let template = stringArg(args, keys: ["urlTemplate", "url"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: urlTemplate.")
    }

    let params = (args["params"] ?? args["parameters"]) as? [String: Any] ?? [:]
    let resolved = substitutePlaceholders(template: template, params: params)

    guard let url = URL(string: resolved), let scheme = url.scheme?.lowercased(), !scheme.isEmpty else {
      return fail(code: "invalid_arguments", message: "Shortcut URL must include a valid scheme.")
    }

    let blocked: Set<String> = ["javascript", "file", "content", "data", "vbscript", "about", "blob"]
    if blocked.contains(scheme) {
      return fail(code: "invalid_arguments", message: "URL scheme \"\(scheme):\" is not permitted for custom shortcuts.")
    }

    let opened = await openExternalURL(url)
    return opened
      ? ok(text: "Launched shortcut URL.", data: ["url": resolved, "scheme": scheme])
      : fail(code: "unavailable", message: "No app on this device can open \"\(scheme):\" links.")
  }

  private func callStart(args: [String: Any]) async -> [String: Any] {
    guard let rawPhone = stringArg(args, keys: ["phoneNumber", "phone", "number"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: phoneNumber.")
    }
    let allowed = CharacterSet(charactersIn: "0123456789+*#,")
    let sanitized = String(rawPhone.unicodeScalars.filter { allowed.contains($0) })
    guard !sanitized.isEmpty, let url = URL(string: "tel:\(sanitized)") else {
      return fail(code: "invalid_arguments", message: "Phone number contains no dialable digits.")
    }
    let contactName = stringArg(args, keys: ["contactName", "name"])
    let target = contactName.map { "\($0) (\(sanitized))" } ?? sanitized

    guard await openExternalURL(url) else {
      return fail(code: "unavailable", message: "Phone calls are unavailable on this device.")
    }
    var data: [String: Any] = ["phoneNumber": sanitized, "placed": false, "requiresUserConfirmation": true]
    if let contactName { data["contactName"] = contactName }
    return ok(
      text: "iOS is asking the user to confirm the call to \(target) (\"Call …?\"). The call starts only if they tap Call.",
      data: data
    )
  }

  private func shareText(args: [String: Any]) async -> [String: Any] {
    guard let text = (args["text"] ?? args["message"] ?? args["body"]) as? String,
          !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return fail(code: "invalid_arguments", message: "Missing required argument: text.")
    }
    let app = stringArg(args, keys: ["app"])?.lowercased() ?? "any"
    let digits = stringArg(args, keys: ["phoneNumber", "phone"])
      .map { String($0.unicodeScalars.filter { CharacterSet.decimalDigits.contains($0) }) }
      .flatMap { $0.isEmpty ? nil : $0 }
    let encoded = encodeComponent(text)

    var directUrl: URL?
    var appName = ""
    switch app {
    case "whatsapp":
      appName = "WhatsApp"
      directUrl = digits.map { URL(string: "https://wa.me/\($0)?text=\(encoded)") }
        ?? URL(string: "whatsapp://send?text=\(encoded)")
    case "telegram":
      appName = "Telegram"
      directUrl = URL(string: "tg://msg?text=\(encoded)")
    case "signal":
      appName = "Signal"
    case "messenger":
      appName = "Messenger"
    default:
      break
    }

    if let directUrl, await openExternalURL(directUrl) {
      let recipient = (app == "whatsapp" && digits != nil) ? " addressed to \(digits!)" : ""
      return ok(
        text: "Opened \(appName) with the message prefilled\(recipient). The user still needs to pick the chat if asked and tap Send.",
        data: ["app": app, "method": "app_link"]
      )
    }

    let presented = await MainActor.run { () -> Bool in
      PulpoPresenter.present(UIActivityViewController(activityItems: [text], applicationActivities: nil))
    }
    guard presented else {
      return fail(code: "unavailable", message: "Pulpo must be open on screen to show the share sheet.")
    }

    let reason: String
    if directUrl != nil {
      reason = "\(appName) could not be opened directly (it may not be installed), so the share sheet opened instead."
    } else if !appName.isEmpty {
      reason = "\(appName) can't be prefilled directly on iOS, so the share sheet opened; the user picks \(appName) there."
    } else {
      reason = "Opened the share sheet with the text; the user picks the app to share to."
    }
    return ok(
      text: reason + " Nothing is sent until the user sends it.",
      data: ["app": app, "method": "share_sheet"]
    )
  }

  private func addContact(args: [String: Any]) async -> [String: Any] {
    let name = stringArg(args, keys: ["name", "displayName"])
    let phone = stringArg(args, keys: ["phoneNumber", "phone"])
    let email = stringArg(args, keys: ["email"])
    let company = stringArg(args, keys: ["company", "organization"])
    let notes = stringArg(args, keys: ["notes", "note"])
    guard name != nil || phone != nil || email != nil || company != nil else {
      return fail(code: "invalid_arguments", message: "Provide at least one of name, phoneNumber, email, or company.")
    }

    let presented = await MainActor.run { () -> Bool in
      let contact = CNMutableContact()
      if let name {
        if let parts = PersonNameComponentsFormatter().personNameComponents(from: name),
           parts.givenName != nil || parts.familyName != nil {
          contact.namePrefix = parts.namePrefix ?? ""
          contact.givenName = parts.givenName ?? ""
          contact.middleName = parts.middleName ?? ""
          contact.familyName = parts.familyName ?? ""
          contact.nameSuffix = parts.nameSuffix ?? ""
        } else {
          contact.givenName = name
        }
      }
      if let phone {
        contact.phoneNumbers = [CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: phone))]
      }
      if let email {
        contact.emailAddresses = [CNLabeledValue(label: CNLabelOther, value: email as NSString)]
      }
      if let company { contact.organizationName = company }
      // Notes are left out: writing them requires Apple's restricted contacts-notes entitlement.

      let editor = CNContactViewController(forNewContact: contact)
      let delegate = ContactEditorDelegate()
      editor.delegate = delegate
      let navigation = UINavigationController(rootViewController: editor)
      guard PulpoPresenter.present(navigation) else { return false }
      PulpoPresenter.contactEditorDelegate = delegate
      return true
    }
    guard presented else {
      return fail(code: "unavailable", message: "Pulpo must be open on screen to show the new contact form.")
    }

    let label = name ?? company ?? phone ?? email ?? "the contact"
    var text = "Opened a prefilled new contact form for \(label). It is not saved yet: the user needs to review it and tap Done."
    if let notes { text += " iOS can't prefill notes, so the user would add them by hand: \(notes)" }
    var data: [String: Any] = ["saved": false, "requiresUserConfirmation": true]
    if let name { data["name"] = name }
    if let phone { data["phoneNumber"] = phone }
    if let email { data["email"] = email }
    if let company { data["company"] = company }
    return ok(text: text, data: data)
  }

  private func mediaPlay(args: [String: Any]) async -> [String: Any] {
    guard let query = stringArg(args, keys: ["query", "search", "title"]) else {
      return fail(code: "invalid_arguments", message: "Missing required argument: query.")
    }
    let app = stringArg(args, keys: ["app"])?.lowercased() ?? ""
    let kind = stringArg(args, keys: ["kind", "type"])?.lowercased()
    let encoded = encodeComponent(query)

    let appName: String
    let candidates: [String]
    if app.contains("spotify") {
      appName = "Spotify"
      candidates = ["spotify:search:\(encoded)", "https://open.spotify.com/search/\(encoded)"]
    } else if app.contains("youtube") {
      appName = "YouTube Music"
      candidates = ["https://music.youtube.com/search?q=\(encoded)"]
    } else if kind == "podcast" {
      appName = "Apple Podcasts"
      candidates = ["podcasts://podcasts.apple.com/search?term=\(encoded)", "https://podcasts.apple.com/search?term=\(encoded)"]
    } else {
      appName = "Apple Music"
      candidates = ["music://music.apple.com/search?term=\(encoded)", "https://music.apple.com/search?term=\(encoded)"]
    }

    for candidate in candidates {
      guard let url = URL(string: candidate) else { continue }
      if await openExternalURL(url) {
        var data: [String: Any] = ["app": appName, "query": query, "url": candidate, "playing": false]
        if let kind { data["kind"] = kind }
        return ok(
          text: "Opened a \(appName) search for \"\(query)\". iOS doesn't let Pulpo start playback in another app, so the user may need to tap play.",
          data: data
        )
      }
    }
    return fail(code: "unavailable", message: "Unable to open \(appName) on this device.")
  }

  // MARK: - Helpers

  private func encodeComponent(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: Self.urlComponentAllowed) ?? value
  }

  private func openExternalURL(_ url: URL) async -> Bool {
    await Self.openOnMain(url)
  }

  @MainActor
  private static func openOnMain(_ url: URL) async -> Bool {
    await UIApplication.shared.open(url, options: [:])
  }

  private static let urlComponentAllowed = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
  )

  private static let placeholderRegex = try? NSRegularExpression(pattern: "\\{\\{\\s*([a-zA-Z0-9_.-]+)\\s*\\}\\}")

  private func substitutePlaceholders(template: String, params: [String: Any]) -> String {
    guard let regex = Self.placeholderRegex else {
      return template
    }
    let nsString = template as NSString
    let matches = regex.matches(in: template, range: NSRange(location: 0, length: nsString.length))
    var result = template
    for match in matches.reversed() {
      let keyRange = match.range(at: 1)
      let key = nsString.substring(with: keyRange).trimmingCharacters(in: .whitespaces)
      let rawValue = params[key].map { "\($0)" } ?? ""
      // Component-safe like Android's Uri.encode: '&', '=', '?' and '/' in a value must not split the URL.
      let encoded = rawValue.addingPercentEncoding(withAllowedCharacters: Self.urlComponentAllowed) ?? rawValue
      if let fullRange = Range(match.range, in: result) {
        result.replaceSubrange(fullRange, with: encoded)
      }
    }
    return result
  }

  private func ok(text: String, data: [String: Any]? = nil) -> [String: Any] {
    var payload: [String: Any] = ["ok": true, "text": text]
    if let data { payload["data"] = data }
    return payload
  }

  private func fail(code: String, message: String) -> [String: Any] {
    ["ok": false, "code": code, "message": message]
  }

  private func stringArg(_ args: [String: Any], keys: [String]) -> String? {
    for key in keys {
      if let value = args[key] as? String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
      }
    }
    return nil
  }

  private func intArg(_ args: [String: Any], keys: [String]) -> Int? {
    for key in keys {
      if let v = args[key] as? Int { return v }
      if let v = args[key] as? Double { return Int(v) }
      if let v = args[key] as? NSNumber { return v.intValue }
      if let s = args[key] as? String, let v = Int(s.trimmingCharacters(in: .whitespaces)) { return v }
    }
    return nil
  }

  private func doubleArg(_ args: [String: Any], keys: [String]) -> Double? {
    for key in keys {
      if let v = args[key] as? Double { return v }
      if let v = args[key] as? Int { return Double(v) }
      if let v = args[key] as? NSNumber { return v.doubleValue }
      if let s = args[key] as? String, let v = Double(s.trimmingCharacters(in: .whitespaces)) { return v }
    }
    return nil
  }

  private func boolArg(_ args: [String: Any], keys: [String]) -> Bool? {
    for key in keys {
      if let v = args[key] as? Bool { return v }
      if let s = args[key] as? String {
        switch s.trimmingCharacters(in: .whitespaces).lowercased() {
        case "true", "1", "yes", "on": return true
        case "false", "0", "no", "off": return false
        default: break
        }
      }
    }
    return nil
  }

  private func parseDate(_ value: Any?) -> Date? {
    guard let value else { return nil }
    if let num = value as? NSNumber {
      let raw = num.doubleValue
      let seconds = raw > 9_999_999_999 ? raw / 1000.0 : raw
      return Date(timeIntervalSince1970: seconds)
    }
    guard let raw = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return nil
    }
    return CachedDateFormatters.shared.parse(raw)
  }

  private func formatIso(_ date: Date) -> String {
    CachedDateFormatters.shared.formatIso(date)
  }
}

private extension String {
  func ifEmpty(_ fallback: String) -> String {
    isEmpty ? fallback : self
  }
}
