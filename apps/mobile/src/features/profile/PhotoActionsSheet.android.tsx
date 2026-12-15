import { useRef } from 'react';
import { Column, Host, Icon, ListItem, ModalBottomSheet, Text, useMaterialColors, type ModalBottomSheetRef } from '@expo/ui/jetpack-compose';
import { clickable, padding } from '@expo/ui/jetpack-compose/modifiers';
import { materialIcon } from '../../platform/materialIcons';
import type { PhotoActionsSheetProps } from './PhotoActionsSheet.types';

/**
 * Material 3 modal bottom sheet with the profile picture actions. The sheet slides away before an
 * action runs, so the photo picker or camera opens over the profile screen, not over the sheet.
 */
export function PhotoActionsSheet({ visible, title, actions, onClose }: PhotoActionsSheetProps) {
  const colors = useMaterialColors();
  const sheet = useRef<ModalBottomSheetRef>(null);
  if (!visible) return null;
  const run = async (onPress: () => void) => {
    await sheet.current?.hide();
    onClose();
    onPress();
  };
  return <Host style={{ position: 'absolute', width: 1, height: 1 }}>
    <ModalBottomSheet ref={sheet} onDismissRequest={onClose} containerColor={colors.surfaceContainerLow}>
      <Column modifiers={[padding(0, 0, 0, 16)]}>
        <Text style={{ typography: 'titleMedium' }} modifiers={[padding(16, 0, 16, 8)]}>{title}</Text>
        {actions.map((action) => {
          const color = action.destructive ? colors.error : colors.onSurface;
          return <ListItem key={action.label} modifiers={[clickable(() => void run(action.onPress))]}
            colors={{ containerColor: colors.surfaceContainerLow, contentColor: color, leadingContentColor: action.destructive ? colors.error : colors.onSurfaceVariant }}>
            <ListItem.LeadingContent><Icon source={materialIcon(action.icon)} size={24} /></ListItem.LeadingContent>
            <ListItem.HeadlineContent><Text style={{ typography: 'bodyLarge' }}>{action.label}</Text></ListItem.HeadlineContent>
          </ListItem>;
        })}
      </Column>
    </ModalBottomSheet>
  </Host>;
}
