import AVFoundation
import KeyboardCore
import Observation
import PulpoServices
import UIKit

/// Records dictation for the keyboard, which cannot use the microphone itself.
///
/// The keyboard opens the app (or, while the app is on standby, just sends a
/// command); the app records with the microphone, uploads the audio to Pulpo,
/// and hands the transcript back through the App Group. After a dictation the
/// audio engine keeps running for a few minutes so the next one starts without
/// leaving the current app, because iOS does not let a backgrounded app start
/// recording.
@Observable
final class DictationService {
  enum Phase: Equatable {
    case idle, preparing, recording, transcribing, finished, failed(String)
  }

  static let maximumSeconds: TimeInterval = 90

  private(set) var phase: Phase = .idle
  private(set) var levels: [Float] = []
  private(set) var startedAt: Date?
  private(set) var transcript: String?
  private(set) var standbyUntil: Date?
  /// Whether the most recent dictation was started from another app's keyboard.
  private(set) var startedFromKeyboard = false

  /// Sending the person back to the app they were typing in, once recording runs.
  enum ReturnState: Equatable {
    case none, finding, returned(String?), failed
  }
  private(set) var returnState: ReturnState = .none
  @ObservationIgnored var sessionProvider: (() -> StoredSession?)?
  @ObservationIgnored var onUnauthorized: (() -> Void)?
  @ObservationIgnored private let bridge = DictationBridge()
  @ObservationIgnored private let engine = AVAudioEngine()
  @ObservationIgnored private let capture = Capture()
  @ObservationIgnored private var lifecycle = DictationRequestLifecycle()
  @ObservationIgnored private var uploadTask: Task<Void, Never>?
  private var request: UUID? { lifecycle.requestID }
  @ObservationIgnored private var commandObserver: DarwinNotifications.Observation?
  @ObservationIgnored private var standbyTimer: Timer?
  @ObservationIgnored private var limitTimer: Timer?
  @ObservationIgnored private var levelTimer: Timer?
  @ObservationIgnored private var handledCommand: DictationCommand?
  @ObservationIgnored private var handoffStartedAt: Date?
  /// The host the keyboard named itself, when iOS still tells it (before iOS 26.4).
  @ObservationIgnored private var knownHost: String?

  init() {
    commandObserver = DarwinNotifications.observe(DictationBridge.commandNotification) { [weak self] in
      MainActor.assumeIsolated { self?.handleCommand() }
    }
    bridge?.writeState(.idle)
  }

  var isEngineRunning: Bool { engine.isRunning }

  // MARK: Commands from the keyboard

  private func handleCommand() {
    guard let command = bridge?.readCommand(), command != handledCommand,
          Date().timeIntervalSince(command.issuedAt) < 15 else { return }
    handledCommand = command
    switch command.kind {
    case .start:
      // From the background this only works while the engine is on standby; the
      // keyboard falls back to opening the app.
      if engine.isRunning || UIApplication.shared.applicationState != .background {
        start(request: command.requestID, fromURL: false)
      }
    case .stop:
      if command.requestID == request { stop() }
    case .cancel:
      if command.requestID == request { cancel() }
    }
  }

  // MARK: Recording

  func start(request: UUID, fromURL: Bool, host: String? = nil) {
    if self.request == request, lifecycle.stage == .preparing || lifecycle.stage == .recording || lifecycle.stage == .transcribing { return }
    if lifecycle.attempt != nil { cancel() }
    let attempt = lifecycle.start(request)
    phase = .preparing
    startedFromKeyboard = fromURL
    transcript = nil
    handoffStartedAt = fromURL ? Date() : nil
    knownHost = host.flatMap { HostReturn.isOwnApp($0) ? nil : $0 }
    returnState = fromURL ? .finding : .none
    guard sessionProvider?() != nil else {
      fail("Sign in to Pulpo to use dictation.")
      return
    }
    switch AVAudioApplication.shared.recordPermission {
    case .granted:
      beginRecording(attempt)
    case .undetermined:
      AVAudioApplication.requestRecordPermission { @Sendable granted in
        Task { @MainActor in
          guard self.lifecycle.isCurrent(attempt, at: .preparing) else { return }
          granted ? self.beginRecording(attempt) : self.fail("Pulpo Keyboard needs microphone access to dictate. You can allow it in Settings.")
        }
      }
    default:
      fail("Pulpo Keyboard needs microphone access to dictate. You can allow it in Settings.")
    }
  }

  private func beginRecording(_ attempt: DictationRequestLifecycle.Attempt) {
    guard lifecycle.beginRecording(attempt) else { return }
    guard let bridge else { return fail("The keyboard and app couldn't connect. Reinstall Pulpo Keyboard.") }
    do {
      try startEngineIfNeeded()
      try capture.begin(url: bridge.recordingURL, format: engine.inputNode.outputFormat(forBus: 0))
    } catch {
      return fail("The microphone couldn't start. \(error.localizedDescription)")
    }
    standbyTimer?.invalidate()
    startedAt = Date()
    levels = []
    phase = .recording
    publish()
    let limit = Timer(timeInterval: Self.maximumSeconds, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.stop() } }
    RunLoop.main.add(limit, forMode: .common)
    limitTimer = limit
    let meter = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.pumpLevels() } }
    RunLoop.main.add(meter, forMode: .common)
    levelTimer = meter
    if let since = handoffStartedAt {
      handoffStartedAt = nil
      returnToHost(handoffAt: since, attempt: attempt)
    }
  }

  /// With recording running, reopens the app the keyboard came from. The host name
  /// arrives from UIKit about a second after launch; a host seen shortly before this
  /// handoff still counts, an older one doesn't.
  private func returnToHost(handoffAt: Date, attempt: DictationRequestLifecycle.Attempt) {
    let recordingAfter = Date().timeIntervalSince(handoffAt)
    let named = knownHost
    knownHost = nil
    let resolve: (@escaping (String?) -> Void) -> Void = { done in
      if let named { return done(named) }
      HostAppObserver.shared.waitForHost(since: handoffAt.addingTimeInterval(-5), timeout: 3, completion: done)
    }
    resolve { [weak self] bundle in
      guard let self, self.lifecycle.isCurrent(attempt, at: .recording) else { return }
      let waited = Date().timeIntervalSince(handoffAt)
      guard self.phase == .recording, let bundle else {
        self.returnState = .failed
        Diagnostics.record("app", "return", ["outcome": bundle == nil ? "no-host" : "not-recording", "observer": HostAppObserver.shared.isAvailable, "recordingMs": Int(recordingAfter * 1000), "waitedMs": Int(waited * 1000)])
        return
      }
      HostReturn.open(bundle, isAuthorized: { [weak self] in
        self?.lifecycle.isCurrent(attempt, at: .recording) == true
      }) { method in
        guard self.lifecycle.isCurrent(attempt, at: .recording) else { return }
        self.returnState = method == .none ? .failed : .returned(HostReturn.name(for: bundle))
        Diagnostics.record("app", "return", ["outcome": method == .none ? "failed" : "returned", "method": method.rawValue, "host": bundle, "recordingMs": Int(recordingAfter * 1000), "hostMs": Int(waited * 1000)])
      }
    }
  }

  private func startEngineIfNeeded() throws {
    guard !engine.isRunning else { return }
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothHFP])
    try session.setActive(true)
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw CocoaError(.featureUnsupported) }
    input.removeTap(onBus: 0)
    let capture = capture
    // Runs on the audio thread.
    input.installTap(onBus: 0, bufferSize: 2048, format: format) { @Sendable buffer, _ in
      capture.append(buffer)
    }
    engine.prepare()
    try engine.start()
  }

  private func pumpLevels() {
    levels = capture.levels
    bridge?.writeLevels(levels)
  }

  func stop() {
    guard phase == .recording, let attempt = lifecycle.beginTranscribing() else { return }
    limitTimer?.invalidate()
    levelTimer?.invalidate()
    let url = capture.finish()
    phase = .transcribing
    publish()
    enterStandby()
    guard let url, let session = sessionProvider?() else { return fail("Sign in to Pulpo to use dictation.") }
    let audio = (try? Data(contentsOf: url)) ?? Data()
    try? FileManager.default.removeItem(at: url)
    guard audio.count > 500 else { return fail("No speech was detected.") }
    let client = PulpoClient(instance: session.instance, token: session.token)
    let task = UIApplication.shared.beginBackgroundTask(withName: "dictation-upload")
    uploadTask = Task {
      defer { UIApplication.shared.endBackgroundTask(task) }
      do {
        try Task.checkCancellation()
        let text = try await client.transcribe(audio: audio)
        guard !Task.isCancelled, self.lifecycle.finish(attempt) else { return }
        self.uploadTask = nil
        self.transcript = text
        self.phase = .finished
        self.publish()
      } catch let error as PulpoError {
        guard !Task.isCancelled, self.lifecycle.isCurrent(attempt, at: .transcribing) else { return }
        if error.isUnauthorized { self.onUnauthorized?() }
        self.fail(error.code == "dictation_no_speech" ? "No speech was detected." : error.message)
      } catch {
        guard !Task.isCancelled, self.lifecycle.isCurrent(attempt, at: .transcribing) else { return }
        self.fail("The recording couldn't be transcribed.")
      }
    }
  }

  func cancel() {
    lifecycle.cancel()
    uploadTask?.cancel()
    uploadTask = nil
    handoffStartedAt = nil
    transcript = nil
    limitTimer?.invalidate()
    levelTimer?.invalidate()
    if let url = capture.finish() { try? FileManager.default.removeItem(at: url) }
    phase = .idle
    publish()
    enterStandby()
  }

  private func fail(_ message: String) {
    guard let attempt = lifecycle.attempt, lifecycle.fail(attempt) else { return }
    uploadTask = nil
    handoffStartedAt = nil
    if returnState == .finding { returnState = .failed }
    limitTimer?.invalidate()
    levelTimer?.invalidate()
    if let url = capture.finish() { try? FileManager.default.removeItem(at: url) }
    phase = .failed(message)
    endStandby()
  }

  // MARK: Standby

  /// Keeps the microphone running (and discarding audio) so the keyboard can start
  /// the next dictation without switching apps.
  private func enterStandby() {
    let minutes = SettingsStore().load().dictationStandbyMinutes
    guard minutes > 0, engine.isRunning else { return endStandby() }
    standbyUntil = Date().addingTimeInterval(TimeInterval(minutes * 60))
    standbyTimer?.invalidate()
    let timer = Timer(timeInterval: TimeInterval(minutes * 60), repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.endStandby() } }
    RunLoop.main.add(timer, forMode: .common)
    standbyTimer = timer
    publish()
  }

  func endStandby() {
    standbyTimer?.invalidate()
    guard phase != .recording else { return }
    standbyUntil = nil
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    publish()
  }

  // MARK: Bridge

  private func publish() {
    let shared: DictationState.Phase
    var message: String?
    switch phase {
    // Permission is still pending. Keep the keyboard's connecting panel rather
    // than publishing an idle response that would clear its pending request.
    case .preparing: return
    case .idle: shared = .idle
    case .recording: shared = .recording
    case .transcribing: shared = .transcribing
    case .finished: shared = .finished
    case .failed(let text):
      shared = .failed
      message = text
    }
    bridge?.writeState(DictationState(
      phase: shared, requestID: lifecycle.responseRequestID, standbyUntil: engine.isRunning ? standbyUntil : nil,
      startedAt: startedAt, transcript: transcript, errorMessage: message
    ))
  }
}

/// Writes microphone buffers to an AAC file off the real-time audio tap thread
/// and tracks recent levels.
nonisolated final class Capture: @unchecked Sendable {
  private let lock = NSLock()
  private let writeQueue = DispatchQueue(label: "com.isaacthoman.pulpo.dictation.write", qos: .userInitiated)
  private var isRecording = false
  private var generation: UInt64 = 0
  private var recent: [Float] = []

  // Accessed strictly on `writeQueue`.
  private var file: AVAudioFile?
  private var url: URL?
  private var monoFormat: AVAudioFormat?
  private var writeBuffer: AVAudioPCMBuffer?
  private var writeGeneration: UInt64 = 0

  func begin(url: URL, format: AVAudioFormat) throws {
    guard let monoFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false) else {
      throw CocoaError(.featureUnsupported)
    }
    try? FileManager.default.removeItem(at: url)
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatMPEG4AAC,
      AVSampleRateKey: format.sampleRate,
      AVNumberOfChannelsKey: 1,
      AVEncoderBitRateKey: 48_000,
    ]
    let created = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    let currentGeneration: UInt64 = lock.withLock {
      recent = []
      isRecording = true
      generation &+= 1
      return generation
    }
    writeQueue.sync {
      file = created
      self.url = url
      self.monoFormat = monoFormat
      writeBuffer = nil
      writeGeneration = currentGeneration
    }
  }

  func append(_ buffer: AVAudioPCMBuffer) {
    let count = Int(buffer.frameLength)
    guard count > 0, let channel = buffer.floatChannelData?[0] else { return }
    var sum: Float = 0
    for index in 0..<count {
      let sample = channel[index]
      sum += sample * sample
    }
    let level = DictationLevels.normalized(rms: (sum / Float(count)).squareRoot())
    let (active, gen): (Bool, UInt64) = lock.withLock {
      recent.append(level)
      if recent.count > DictationBridge.levelCount { recent.removeFirst(recent.count - DictationBridge.levelCount) }
      return (isRecording, generation)
    }
    guard active else { return }
    // Copy channel 0 out of CoreAudio's reusable buffer before returning from the tap.
    let samples = Array(UnsafeBufferPointer(start: channel, count: count))
    writeQueue.async { [self] in
      guard writeGeneration == gen, let file, let monoFormat else { return }
      let frameCount = AVAudioFrameCount(count)
      let pcm: AVAudioPCMBuffer
      if let existing = writeBuffer, existing.frameCapacity >= frameCount {
        pcm = existing
      } else if let created = AVAudioPCMBuffer(pcmFormat: monoFormat, frameCapacity: frameCount) {
        writeBuffer = created
        pcm = created
      } else {
        return
      }
      pcm.frameLength = frameCount
      guard let target = pcm.floatChannelData?[0] else { return }
      samples.withUnsafeBufferPointer { source in
        if let base = source.baseAddress { target.update(from: base, count: count) }
      }
      try? file.write(from: pcm)
    }
  }

  var levels: [Float] { lock.withLock { recent } }

  /// Drains pending writes, closes the file, and returns its location.
  func finish() -> URL? {
    lock.withLock {
      isRecording = false
      generation &+= 1
    }
    return writeQueue.sync {
      let finished = file == nil ? nil : url
      file = nil
      url = nil
      writeBuffer = nil
      return finished
    }
  }
}
