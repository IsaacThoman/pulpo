import ExpoModulesCore
import QuickLook
import UIKit

public final class PulpoOfficePreviewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PulpoOfficePreview")
    View(OfficePreviewView.self) {
      Events("onUnavailable")
      Prop("uri") { (view, value: String) in view.open(value) }
    }
  }
}

/** Contain Quick Look so the parent screen keeps Share and Edit available. */
private final class OfficePreviewView: ExpoView, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  let onUnavailable = EventDispatcher()
  private var item: NSURL?
  private let preview = QLPreviewController()

  func open(_ value: String) {
    guard let source = URL(string: value), source.isFileURL else { return unavailable() }
    let url = source.standardizedFileURL.resolvingSymlinksInPath()
    guard url != item as URL? else { return }
    let files = FileManager.default
    let cache = files.urls(for: .cachesDirectory, in: .userDomainMask)[0].standardizedFileURL.resolvingSymlinksInPath()
    guard url.path.hasPrefix(cache.path + "/"), files.fileExists(atPath: url.path),
          QLPreviewController.canPreview(url as NSURL) else { return unavailable() }
    item = url as NSURL
    attach()
    preview.reloadData()
  }

  private func unavailable() {
    DispatchQueue.main.async { [weak self] in self?.onUnavailable([:]) }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      attach()
    } else if preview.parent != nil {
      preview.willMove(toParent: nil)
      preview.view.removeFromSuperview()
      preview.removeFromParent()
    }
  }

  private func attach() {
    guard window != nil, item != nil, preview.parent == nil else { return }
    var responder: UIResponder? = next
    while let current = responder, !(current is UIViewController) { responder = current.next }
    guard let parent = responder as? UIViewController else { return }
    preview.dataSource = self
    preview.delegate = self
    parent.addChild(preview)
    preview.view.frame = bounds
    preview.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(preview.view)
    preview.didMove(toParent: parent)
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { item == nil ? 0 : 1 }
  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { item! }
  func previewController(_ controller: QLPreviewController, shouldOpen url: URL, for item: QLPreviewItem) -> Bool { false }
}
