import ExpoModulesCore
import UIKit

struct QueuedMessageRow: Record {
  @Field var id: String = ""
  @Field var kind: String = ""
  @Field var canRetry: Bool = false
  @Field var content: String = ""
  @Field var detail: String = ""
  @Field var status: String = ""
  @Field var isEditing: Bool = false
  @Field var canEdit: Bool = false
  @Field var canDelete: Bool = false
  @Field var canReorder: Bool = false
}

// Draw separators above entries so the queue never has a trailing row divider.
private final class QueuedMessageCell: UITableViewCell {
  private static let symbolConfiguration = UIImage.SymbolConfiguration(pointSize: 14, weight: .regular)
  private static let retryIcon = UIImage(systemName: "arrow.clockwise", withConfiguration: symbolConfiguration)
  private static let deleteIcon = UIImage(systemName: "trash", withConfiguration: symbolConfiguration)
  private static let editIcon = UIImage(systemName: "pencil", withConfiguration: symbolConfiguration)
  private static let cancelEditIcon = UIImage(systemName: "xmark", withConfiguration: symbolConfiguration)
  private static let restoreDraftIcon = UIImage(systemName: "arrow.uturn.backward", withConfiguration: symbolConfiguration)

  private let separator = UIView()
  private let card = UIView()
  private let contentLabel = UILabel()
  private let detailLabel = UILabel()
  private let labelsStack = UIStackView()
  private let retryButton = UIButton(type: .system)
  private let deleteButton = UIButton(type: .system)
  private let editButton = UIButton(type: .system)
  private let rowStack = UIStackView()

  private var rowId = ""
  private var onAction: ((String, String) -> Void)?

  var showsSeparator = false { didSet { separator.isHidden = !showsSeparator } }

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    selectionStyle = .none
    backgroundColor = .clear

    separator.backgroundColor = .separator
    separator.isUserInteractionEnabled = false
    separator.isHidden = true
    addSubview(separator)

    card.layer.cornerRadius = 8
    card.translatesAutoresizingMaskIntoConstraints = false
    contentView.addSubview(card)

    contentLabel.font = .preferredFont(forTextStyle: .subheadline)
    contentLabel.adjustsFontForContentSizeCategory = true

    detailLabel.font = .preferredFont(forTextStyle: .caption1)
    detailLabel.adjustsFontForContentSizeCategory = true
    detailLabel.numberOfLines = 0

    labelsStack.axis = .vertical
    labelsStack.spacing = 2
    labelsStack.isAccessibilityElement = true
    labelsStack.addArrangedSubview(contentLabel)
    labelsStack.addArrangedSubview(detailLabel)

    configureActionButton(retryButton, image: Self.retryIcon, action: #selector(handleRetry))
    configureActionButton(deleteButton, image: Self.deleteIcon, action: #selector(handleDelete))
    configureActionButton(editButton, image: Self.editIcon, action: #selector(handleEdit))
    retryButton.isHidden = true

    rowStack.alignment = .center
    rowStack.translatesAutoresizingMaskIntoConstraints = false
    rowStack.addArrangedSubview(labelsStack)
    rowStack.addArrangedSubview(retryButton)
    rowStack.addArrangedSubview(deleteButton)
    rowStack.addArrangedSubview(editButton)
    card.addSubview(rowStack)

    var constraints = [
      card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
      card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
      card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 0),
      card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: 0),
      rowStack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 5),
      rowStack.trailingAnchor.constraint(equalTo: card.trailingAnchor),
      rowStack.topAnchor.constraint(equalTo: card.topAnchor, constant: 4),
      rowStack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -4),
    ]
    for button in [retryButton, deleteButton, editButton] {
      let width = button.widthAnchor.constraint(equalToConstant: 44)
      let height = button.heightAnchor.constraint(equalToConstant: 44)
      // Priority 999 avoids UISV-hiding constraint conflicts when retryButton is hidden.
      width.priority = UILayoutPriority(999)
      height.priority = UILayoutPriority(999)
      constraints.append(width)
      constraints.append(height)
    }
    NSLayoutConstraint.activate(constraints)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  private func configureActionButton(_ button: UIButton, image: UIImage?, action: Selector) {
    button.setImage(image, for: .normal)
    button.tintColor = .secondaryLabel
    button.addTarget(self, action: action, for: .touchUpInside)
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    rowId = ""
    onAction = nil
    labelsStack.accessibilityCustomActions = nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    separator.frame = CGRect(x: 5, y: 0, width: max(0, bounds.width - 10), height: 1 / traitCollection.displayScale)
    bringSubviewToFront(separator)
  }

  func configure(
    row: QueuedMessageRow,
    rowIndex: Int,
    accessibilityCustomActions: [UIAccessibilityCustomAction],
    onAction: @escaping (String, String) -> Void
  ) {
    rowId = row.id
    self.onAction = onAction

    card.backgroundColor = row.status == "failed" ? UIColor.systemRed.withAlphaComponent(0.06)
      : row.isEditing ? UIColor.tertiarySystemFill : .clear

    contentLabel.textColor = row.isEditing ? .secondaryLabel : .label
    contentLabel.numberOfLines = row.kind == "shelf" ? 2 : 0
    contentLabel.text = row.content

    detailLabel.textColor = row.status == "failed" ? .systemRed : .secondaryLabel
    detailLabel.text = row.detail
    detailLabel.isHidden = row.detail.isEmpty

    labelsStack.accessibilityLabel = [row.content, row.detail].filter { !$0.isEmpty }.joined(separator: ", ")
    labelsStack.accessibilityValue = row.status
    labelsStack.accessibilityHint = row.canReorder ? "Touch and hold to reorder" : nil
    labelsStack.accessibilityCustomActions = accessibilityCustomActions

    let isShelf = row.kind == "shelf"

    retryButton.isHidden = !row.canRetry
    retryButton.isEnabled = true
    retryButton.accessibilityLabel = isShelf
      ? "Retry saving draft"
      : "Retry queued message \(rowIndex + 1)"

    deleteButton.isEnabled = row.canDelete
    deleteButton.accessibilityLabel = isShelf
      ? "Delete shelved draft"
      : "Delete queued message \(rowIndex + 1)"

    editButton.setImage(
      isShelf ? Self.restoreDraftIcon : row.isEditing ? Self.cancelEditIcon : Self.editIcon,
      for: .normal
    )
    editButton.isEnabled = row.canEdit
    editButton.accessibilityLabel = isShelf
      ? "Restore draft"
      : row.isEditing ? "Cancel queued message edit" : "Edit queued message \(rowIndex + 1)"
  }

  @objc private func handleRetry() {
    onAction?(rowId, "retry")
  }

  @objc private func handleDelete() {
    onAction?(rowId, "delete")
  }

  @objc private func handleEdit() {
    onAction?(rowId, "edit")
  }
}

/// UIKit supplies the long-press lift, insertion preview, autoscroll and drop animation.
public final class QueuedMessagesView: ExpoView, UITableViewDataSource, UITableViewDelegate, UITableViewDragDelegate, UITableViewDropDelegate {
  let onAction = EventDispatcher()
  let onContentHeightChange = EventDispatcher()
  private var contentSizeObservation: NSKeyValueObservation?
  private var reportedHeight: CGFloat = -1
  private let table = UITableView(frame: .zero, style: .plain)
  private var rows: [QueuedMessageRow] = []

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    table.backgroundColor = .clear
    table.separatorStyle = .none
    table.tableFooterView = UIView()
    table.showsVerticalScrollIndicator = true
    table.dataSource = self
    table.delegate = self
    table.dragDelegate = self
    table.dropDelegate = self
    table.dragInteractionEnabled = true
    table.rowHeight = UITableView.automaticDimension
    table.estimatedRowHeight = 56
    table.contentInsetAdjustmentBehavior = .never
    table.register(QueuedMessageCell.self, forCellReuseIdentifier: "queue")
    addSubview(table)
    contentSizeObservation = table.observe(\.contentSize, options: [.new]) { [weak self] _, _ in
      self?.reportContentHeight()
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    table.frame = bounds
    table.layoutIfNeeded()
    reportContentHeight()
  }

  private func reportContentHeight() {
    guard table.bounds.width > 0 else { return }
    let height = ceil(table.contentSize.height)
    guard height != reportedHeight else { return }
    reportedHeight = height
    DispatchQueue.main.async { [weak self] in
      self?.onContentHeightChange(["height": height])
    }
  }

  func setRows(_ value: [QueuedMessageRow]) {
    rows = value
    table.reloadData()
  }

  public func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }

  public func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let row = rows[indexPath.row]
    let cell = tableView.dequeueReusableCell(withIdentifier: "queue", for: indexPath) as! QueuedMessageCell
    cell.showsSeparator = indexPath.row > 0
    let customActions = [-1, 1].compactMap { offset -> UIAccessibilityCustomAction? in
      let target = indexPath.row + offset
      guard row.canReorder, rows.indices.contains(target), rows[target].canReorder else { return nil }
      return UIAccessibilityCustomAction(name: offset < 0 ? "Move up" : "Move down") { [weak self] _ in
        self?.move(id: row.id, to: target)
        return true
      }
    }
    cell.configure(
      row: row,
      rowIndex: indexPath.row,
      accessibilityCustomActions: customActions
    ) { [weak self] id, action in
      self?.onAction(["id": id, "action": action])
    }
    return cell
  }

  public func tableView(_ tableView: UITableView, willDisplay cell: UITableViewCell, forRowAt indexPath: IndexPath) {
    (cell as? QueuedMessageCell)?.showsSeparator = indexPath.row > 0
  }

  public func tableView(_ tableView: UITableView, itemsForBeginning session: UIDragSession, at indexPath: IndexPath) -> [UIDragItem] {
    guard rows[indexPath.row].canReorder else { return [] }
    session.localContext = self
    let item = UIDragItem(itemProvider: NSItemProvider(object: rows[indexPath.row].id as NSString))
    item.localObject = rows[indexPath.row].id
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    return [item]
  }

  public func tableView(_ tableView: UITableView, dropSessionDidUpdate session: UIDropSession, withDestinationIndexPath destinationIndexPath: IndexPath?) -> UITableViewDropProposal {
    guard session.localDragSession?.localContext as? QueuedMessagesView === self,
      let id = session.items.first?.localObject as? String,
      rows.contains(where: { $0.id == id && $0.canReorder }),
      let destination = destinationIndexPath, !rows.isEmpty,
      rows[min(destination.row, rows.count - 1)].canReorder else {
      return UITableViewDropProposal(operation: .forbidden)
    }
    return UITableViewDropProposal(operation: .move, intent: .insertAtDestinationIndexPath)
  }

  private func move(id: String, to destination: Int) {
    guard let source = rows.firstIndex(where: { $0.id == id }),
      rows.indices.contains(destination), source != destination,
      rows[source].canReorder, rows[destination].canReorder else { return }
    let target = rows[destination].id
    let row = rows.remove(at: source)
    rows.insert(row, at: destination)
    table.moveRow(at: IndexPath(row: source, section: 0), to: IndexPath(row: destination, section: 0))
    for cell in table.visibleCells {
      if let indexPath = table.indexPath(for: cell) {
        (cell as? QueuedMessageCell)?.showsSeparator = indexPath.row > 0
      }
    }
    UISelectionFeedbackGenerator().selectionChanged()
    onAction(["id": id, "action": "reorder", "targetMessageId": target, "edge": source < destination ? "after" : "before"])
  }

  public func tableView(_ tableView: UITableView, performDropWith coordinator: UITableViewDropCoordinator) {
    guard let item = coordinator.items.first, let id = item.dragItem.localObject as? String,
      let destination = coordinator.destinationIndexPath, !rows.isEmpty else { return }
    let index = min(destination.row, rows.count - 1)
    move(id: id, to: index)
    coordinator.drop(item.dragItem, toRowAt: IndexPath(row: index, section: 0))
  }
}
