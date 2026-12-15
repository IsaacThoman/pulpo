export type SettingsSection = 'general' | 'interface' | 'personalization' | 'assistant' | 'data' | 'trash' | 'usage';

export type RootStackParamList = {
  Chat: { chatId?: string } | undefined;
  Settings: undefined;
  Account: undefined;
  DeleteAccount: undefined;
  EditProfile: undefined;
  ChangePassword: undefined;
  TwoFactor: undefined;
  Passkeys: undefined;
  Devices: undefined;
  InstanceDetails: undefined;
  SettingsDetail: { section: SettingsSection };
  /** Adds a custom phone shortcut, or edits the one with this id (features/phone-tools). */
  PhoneShortcut: { shortcutId?: string } | undefined;
  /** Configures the on-device Home Assistant connection (features/phone-tools). */
  PhoneSmartHome: undefined;
  /** Friends, friend requests, and the Pool (features/friends). */
  Friends: undefined;
  /** Anyone's profile by username, opened from Friends (features/friends). */
  FriendProfile: { username: string };
  /** A Files folder; null is the top of My files, and trash references (features/trash/folder.ts) the trash. */
  FilesFolder: { folderId: string | null; name?: string };
  /** A collaborative document; `created` opens a new one ready to type in. */
  FileDocument: { fileId: string; name?: string; created?: boolean };
  /** An uploaded Markdown file: read only until it is made editable. */
  FileOfficePreview: { fileId: string; name?: string };
  FileMarkdown: { fileId: string; name?: string };
  AudioPreview: { uri: string; name: string; mimeType: string };
  /** A text, code or Markdown file already on the device, shown in Pulpo (Android). */
  TextPreview: { uri: string; name: string; mimeType?: string };
  /** A quiz to take: a `.quiz` file in Files, or one already on the device (a chat attachment). */
  FileQuiz: { fileId: string; name?: string } | { uri: string; name: string };
  /** A public shared chat opened from a link, over the app (Android; features/chat/shareLinks). */
  SharedChat: { token: string };
};
