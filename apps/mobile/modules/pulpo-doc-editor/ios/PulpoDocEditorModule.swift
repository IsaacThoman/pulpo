import ExpoModulesCore

struct DocToolbarOption: Record {
  @Field var command: String = ""
  @Field var label: String = ""
  @Field var symbol: String?
}

struct DocToolbarItem: Record {
  @Field var command: String = ""
  @Field var menu: String = ""
  @Field var separator: Bool = false
  @Field var options: [DocToolbarOption] = []
  @Field var label: String = ""
  @Field var symbol: String = ""
}

struct DocEditorToolbarState: Record {
  @Field var items: [DocToolbarItem] = []
  @Field var visible: Bool = false
  @Field var active: [String] = []
  @Field var disabled: [String] = []
  @Field var tint: String = "#007AFF"
}

public final class PulpoDocEditorModule: Module {
  /** Final states pulled from editors being torn down arrive here, after their views are gone. */
  static weak var current: PulpoDocEditorModule?

  public func definition() -> ModuleDefinition {
    Name("PulpoDocEditor")
    Constant("protocolVersion") { 2 }
    Events("onFinalState")

    OnCreate {
      PulpoDocEditorModule.current = self
    }

    View(PulpoDocEditorView.self) {
      Events("onMessage", "onTerminate", "onToolbarAction")

      Prop("instanceId") { (view, value: String) in
        view.instanceId = value
      }
      Prop("page") { (view, value: String) in
        view.load(page: value)
      }
      Prop("pageBackground") { (view, value: String) in
        view.setPageBackground(hex: value)
      }
      Prop("toolbar") { (view, value: DocEditorToolbarState) in
        view.configureToolbar(value)
      }

      AsyncFunction("postMessage") { (view: PulpoDocEditorView, message: String) in
        view.post(message)
      }
      AsyncFunction("showFind") { (view: PulpoDocEditorView) in
        view.showFind()
      }
      AsyncFunction("dismissKeyboard") { (view: PulpoDocEditorView) in
        view.dismissKeyboard()
      }
    }
  }

  func sendFinalState(instanceId: String, state: String?) {
    sendEvent("onFinalState", ["instanceId": instanceId, "state": state as Any])
  }
}
