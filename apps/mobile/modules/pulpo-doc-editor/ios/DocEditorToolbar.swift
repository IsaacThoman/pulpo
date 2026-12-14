import SwiftUI
import UIKit

/** What the formatting bar shows; JavaScript sets it from what the editor reports. */
final class DocEditorToolbarModel: ObservableObject {
  @Published var items: [DocToolbarItem] = []
  @Published var active: Set<String> = []
  @Published var disabled: Set<String> = []
  @Published var tint: Color = .accentColor
}

private struct ToolbarButton: View {
  let command: String
  let label: String
  let systemImage: String
  @ObservedObject var model: DocEditorToolbarModel
  let action: (String) -> Void

  var body: some View {
    let active = model.active.contains(command)
    Button {
      UISelectionFeedbackGenerator().selectionChanged()
      action(command)
    } label: {
      Image(systemName: systemImage)
        .font(.system(size: 17, weight: .medium))
        .frame(width: 40, height: 36)
        .foregroundStyle(active ? model.tint : Color.primary)
        .background(active ? model.tint.opacity(0.16) : Color.clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        // A 44-point target around the 40 by 36 highlight.
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(model.disabled.contains(command))
    .opacity(model.disabled.contains(command) ? 0.35 : 1)
    .accessibilityLabel(label)
    .accessibilityShowsLargeContentViewer { Label(label, systemImage: systemImage) }
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityIdentifier("doc-toolbar-\(command)")
  }
}

private struct MenuOption: Identifiable {
  let command: String
  let label: String
  let systemImage: String
  var id: String { command }
}

private struct ToolbarMenu: View {
  let label: String
  let systemImage: String
  let identifier: String
  let options: [MenuOption]
  @ObservedObject var model: DocEditorToolbarModel
  let action: (String) -> Void

  var body: some View {
    // Body text is the default, not a format worth highlighting.
    let active = options.contains { $0.command != "paragraph" && model.active.contains($0.command) }
    Menu {
      ForEach(options) { option in
        Button {
          action(option.command)
        } label: {
          if model.active.contains(option.command) {
            Label(option.label, systemImage: "checkmark")
          } else {
            Label(option.label, systemImage: option.systemImage)
          }
        }
        .disabled(model.disabled.contains(option.command))
      }
    } label: {
      Image(systemName: systemImage)
        .font(.system(size: 17, weight: .medium))
        .frame(width: 40, height: 36)
        .foregroundStyle(active ? model.tint : Color.primary)
        .background(active ? model.tint.opacity(0.16) : Color.clear, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        // A 44-point target around the 40 by 36 highlight.
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .menuStyle(.button)
    .buttonStyle(.plain)
    .accessibilityLabel(label)
    .accessibilityShowsLargeContentViewer { Label(label, systemImage: systemImage) }
    .accessibilityIdentifier("doc-toolbar-\(identifier)")
  }
}

private struct ToolbarSeparator: View {
  var body: some View {
    Rectangle().fill(Color.secondary.opacity(0.25)).frame(width: 1, height: 22).padding(.horizontal, 3)
  }
}

struct DocEditorToolbar: View {
  @ObservedObject var model: DocEditorToolbarModel
  let action: (String) -> Void

  var body: some View {
    HStack(spacing: 0) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 2) {
          ForEach(Array(model.items.enumerated()), id: \.offset) { _, item in
            if item.separator {
              ToolbarSeparator()
            } else if !item.options.isEmpty {
              ToolbarMenu(label: item.label, systemImage: item.symbol, identifier: item.menu, options: item.options.map {
                MenuOption(command: $0.command, label: $0.label, systemImage: $0.symbol ?? item.symbol)
              }, model: model, action: action)
            } else {
              ToolbarButton(command: item.command, label: item.label, systemImage: item.symbol, model: model, action: action)
            }
          }
        }
        .padding(.horizontal, 8)
      }
      ToolbarSeparator()
      Button {
        action("dismissKeyboard")
      } label: {
        Image(systemName: "keyboard.chevron.compact.down")
          .font(.system(size: 17, weight: .medium))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Hide keyboard")
      .accessibilityShowsLargeContentViewer { Label("Hide keyboard", systemImage: "keyboard.chevron.compact.down") }
      .accessibilityIdentifier("doc-toolbar-dismiss")
      .padding(.trailing, 6)
    }
    .frame(height: 48)
    .tint(model.tint)
  }
}

/** The formatting bar as the keyboard's accessory: keyboard-colored, full width, 48 points tall. */
final class DocEditorAccessoryView: UIInputView {
  private let host: UIHostingController<DocEditorToolbar>

  init(model: DocEditorToolbarModel, action: @escaping (String) -> Void) {
    host = UIHostingController(rootView: DocEditorToolbar(model: model, action: action))
    super.init(frame: CGRect(x: 0, y: 0, width: UIScreen.main.bounds.width, height: 48), inputViewStyle: .keyboard)
    allowsSelfSizing = true
    autoresizingMask = [.flexibleWidth]
    host.view.backgroundColor = .clear
    host.view.translatesAutoresizingMaskIntoConstraints = false
    host.safeAreaRegions = []
    addSubview(host.view)
    NSLayoutConstraint.activate([
      host.view.leadingAnchor.constraint(equalTo: leadingAnchor),
      host.view.trailingAnchor.constraint(equalTo: trailingAnchor),
      host.view.topAnchor.constraint(equalTo: topAnchor),
      host.view.bottomAnchor.constraint(equalTo: bottomAnchor),
      host.view.heightAnchor.constraint(equalToConstant: 48),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: 48)
  }
}
