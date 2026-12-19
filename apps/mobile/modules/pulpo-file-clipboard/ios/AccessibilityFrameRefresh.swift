import ObjectiveC.runtime
import UIKit

/// SwiftUI reports a hosted control's accessibility frame from where it was at its last layout.
/// The composer rides the keyboard and the chat slides with the drawer through transforms, which
/// lay nothing out, so VoiceOver (and Voice Control, Switch Control) found the Send, Add attachment
/// and Agent buttons where they were before the keyboard moved: behind it, or off screen.
/// Once a move settles, make SwiftUI place its hosting views again and tell assistive technologies.
/// (Verified in the simulator: the composer buttons and the drawer's Settings button report their
/// drawn frames after the keyboard hides and the drawer slides; before, they kept the old ones.)
@MainActor
enum AccessibilityFrameRefresh {
  private static var observers: [NSObjectProtocol] = []
  private static var refreshScheduled = false
  private static var hostingClassCache: [ObjectIdentifier: Bool] = [:]
  private static let lastWindowRects = NSMapTable<UIView, NSValue>.weakToStrongObjects()

  static func observeKeyboard() {
    guard observers.isEmpty else { return }
    let center = NotificationCenter.default
    // "Did" notifications arrive after the keyboard animation, when the transforms have settled.
    observers = [UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidHideNotification].map { name in
      center.addObserver(forName: name, object: nil, queue: .main) { _ in
        MainActor.assumeIsolated { refresh() }
      }
    }
  }

  static func refresh() {
    guard !refreshScheduled else { return }
    refreshScheduled = true
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        refreshScheduled = false
        performRefresh()
      }
    }
  }

  private static func performRefresh() {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
    var updatedCount = 0
    for window in windows where !window.isHidden && window.windowLevel == .normal {
      updatedCount += relayoutHostingViews(in: window, window: window)
    }
    guard updatedCount > 0 else { return }
    UIAccessibility.post(notification: .layoutChanged, argument: nil)
  }

  private static func isHostingView(_ view: UIView) -> Bool {
    let cls: AnyClass = type(of: view)
    let key = ObjectIdentifier(cls)
    if let cached = hostingClassCache[key] {
      return cached
    }
    let matched = strstr(class_getName(cls), "_UIHostingView") != nil
    hostingClassCache[key] = matched
    return matched
  }

  private static func rectsApproximatelyEqual(_ lhs: CGRect, _ rhs: CGRect) -> Bool {
    abs(lhs.origin.x - rhs.origin.x) < 0.5
      && abs(lhs.origin.y - rhs.origin.y) < 0.5
      && abs(lhs.size.width - rhs.size.width) < 0.5
      && abs(lhs.size.height - rhs.size.height) < 0.5
  }

  private static func relayoutHostingViews(in view: UIView, window: UIWindow) -> Int {
    var count = 0
    // SwiftUI's own hosting view (`_UIHostingView<…>`): only a change of its frame makes SwiftUI
    // recompute where its content sits on screen. Move it by a point and back within this
    // run loop turn, so nothing is drawn in between, skipping views whose window rect did not move.
    if isHostingView(view), !view.bounds.isEmpty {
      let windowRect = view.convert(view.bounds, to: window)
      if !windowRect.isNull, !windowRect.isInfinite {
        let previous = lastWindowRects.object(forKey: view)?.cgRectValue
        if previous == nil || !rectsApproximatelyEqual(previous!, windowRect) {
          let frame = view.frame
          view.frame = frame.offsetBy(dx: 1, dy: 0)
          view.layoutIfNeeded()
          view.frame = frame
          view.layoutIfNeeded()
          lastWindowRects.setObject(NSValue(cgRect: windowRect), forKey: view)
          count += 1
        }
      }
    }
    for subview in view.subviews where !subview.isHidden && subview.alpha > 0.01 {
      count += relayoutHostingViews(in: subview, window: window)
    }
    return count
  }
}
