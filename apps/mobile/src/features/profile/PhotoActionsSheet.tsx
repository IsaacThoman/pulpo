import type { PhotoActionsSheetProps } from './PhotoActionsSheet.types';

/** iOS shows the photo actions in a SwiftUI menu, so there is no sheet outside Android. */
export function PhotoActionsSheet(_props: PhotoActionsSheetProps) {
  return null;
}
