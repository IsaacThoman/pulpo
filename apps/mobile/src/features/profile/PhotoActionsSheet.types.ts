export type PhotoAction = { label: string; icon: string; destructive?: boolean; onPress: () => void };
export type PhotoActionsSheetProps = { visible: boolean; title: string; actions: PhotoAction[]; onClose: () => void };
