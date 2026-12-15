import { CustomInstructionsSettings } from '../../../features/personalization/CustomInstructionsSettings';
import { AssistantSettings } from '../../../features/assistant/AssistantSettingsScreen';
import { EXPIRATION_LABELS } from '../../../features/assistant/expirationLabels';
import { ImageGenerationSettings } from '../../../features/image-generation/ImageGenerationSettings';
import { SpeechSettings } from '../../../features/speech/SpeechSettings';
import { UsageLimitsSettings } from '../../../features/usage-limits/UsageLimitsSettings';
import { FriendsSettingsEntry } from '../../../features/friends/FriendsSettingsEntry';
import { AppUpdateSettingsEntry } from '../../../features/app-update/AppUpdateSettingsEntry';
import { AboutSettingsSection } from '../../../features/about/AboutSettingsSection';
import { AppStorePlans } from '../../../features/app-store/AppStorePlans';
import { useAppStorePlans } from '../../../features/app-store/useAppStorePlans';
import { USAGE_AND_BILLING, useCreditsAvailable, useUsageSettingsEntry } from '../../../features/credits/useCredits';
import { MaterialButton, MaterialMenu, MaterialToggleRow } from '../../../platform/MaterialUI';
import { showActions, showAlert } from '../../../platform/materialActions';
import { showSnackbar } from '../../../platform/snackbar';
import { useSubpageBack } from '../../../platform/useSubpageBack';
import { NativeChoiceRow } from '../../../platform/NativeChoiceRow';
import { useAccessibilityAnnouncement } from '../../../platform/accessibilityAnnouncement';
import { showKeyboardShortcuts, useInputDevices } from '../../../shortcuts/keyboard';
import { DeleteAccountForm } from '../../../components/DeleteAccount';
export { EditProfileScreen } from '../../../features/profile/EditProfileScreen';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  Alert, Image, Linking, Platform, Share, StyleSheet, Text, View,
} from 'react-native';
import { AppPressable } from '../../../platform/AppPressable';
import { useNetworkOffline } from '../../../providers/useNetworkOffline';
import { copySensitiveText } from '../../../native/sensitiveClipboard';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { MAX_SIGNED_IN_ACCOUNTS, type PasskeyList, type PasskeySummary, type TrashRetention, type TwoFactorEnrollment, type TwoFactorStatus, type User } from '@pulpo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button as SwiftUIButton,
  Form as SwiftUIForm,
  HStack as SwiftUIHStack,
  Host as SwiftUIHost,
  Image as SwiftUIImage,
  LabeledContent as SwiftUILabeledContent,
  Menu as SwiftUIMenu,
  ProgressView as SwiftUIProgressView,
  RNHostView as SwiftUIRNHostView,
  Section as SwiftUISection,
  SecureField as SwiftUISecureField,
  Spacer as SwiftUISpacer,
  Text as SwiftUIText,
  VStack as SwiftUIVStack,
  useNativeState,
} from '@expo/ui/swift-ui';
import { accessibilityHint, accessibilityLabel, accessibilityValue, background, buttonStyle, contentShape, font, foregroundStyle, frame, labelStyle, lineLimit, scrollDismissesKeyboard, shapes, tint } from '@expo/ui/swift-ui/modifiers';
import { Card, EmptyState, Field, ListRow, LoadError, LoadingState, NativeSwitch, PageHeader, PrimaryButton, Screen, SectionTitle, Segmented } from '../components/PrototypeUI';
import { NativeSettingsLink, NativeToggleRow } from '../components/NativeSettingsRows';
import { useAppTheme } from '../theme';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { SymbolView } from '../../../platform/SymbolView';
import { usePrototypeStore } from '../store/prototypeStore';
import type { RootStackParamList, SettingsSection } from '../navigation';
import { apiRequest, mobileApi } from '../../../api/client';
import { useSessionStore } from '../../../store/session';
import { useRealtimeStore } from '../../../providers/realtimeStore';
import { unsyncedEditsNote } from '../../../features/files/doc/accountSessions';
import { useFilesEnabled } from '../../../features/files/availability';
import { TRASH_RETENTION_LABELS } from '../../../features/trash/api';
import { TRASH_FOLDER_ID } from '../../../features/trash/folder';
import { canUseNativePasskeys, createPkceRequest, nativeRegister, openPasskeyEnrollment, PasskeyCancelledError } from '../../../auth/passkeys';

const formatBytes = (value: number) => value < 1024 * 1024
  ? `${Math.round(value / 1024)} KB`
  : value < 1024 * 1024 * 1024
    ? `${(value / 1024 / 1024).toFixed(1)} MB`
    : `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;

function NativeDestinationRow({ icon, title, detail, onPress }: { icon: string; title: string; detail?: string; onPress: () => void }) {
  return <SwiftUIButton onPress={onPress} modifiers={[buttonStyle('plain'), foregroundStyle('primary')]}><SwiftUIHStack spacing={12} modifiers={[contentShape(shapes.rectangle())]}><SwiftUIImage systemName={icon as never} size={17} modifiers={[frame({ width: 22, height: 22 })]} /><SwiftUIText>{title}</SwiftUIText><SwiftUISpacer />{detail ? <SwiftUIText modifiers={[foregroundStyle('secondary'), font({ textStyle: 'footnote' })]}>{detail}</SwiftUIText> : null}<SwiftUIImage systemName="chevron.right" size={11} modifiers={[foregroundStyle('secondary')]} /></SwiftUIHStack></SwiftUIButton>;
}

export function DeleteAccountScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'DeleteAccount'>) {
  return <DeleteAccountForm onClose={() => navigation.goBack()} />;
}

function NativeAccountRow({ account, active, onSwitch, onSignOut }: { account: User; active: boolean; onSwitch: () => void; onSignOut: () => void }) {
  const theme = useAppTheme();
  return <SwiftUIHStack spacing={12}>
    <SwiftUIButton onPress={onSwitch} modifiers={[buttonStyle('plain'), foregroundStyle('primary'), ...(active ? [accessibilityValue('Current account')] : [])]}><SwiftUIHStack spacing={12} modifiers={[contentShape(shapes.rectangle())]}><SwiftUIRNHostView matchContents><ProfileAvatar size={34} user={account} /></SwiftUIRNHostView><SwiftUIVStack alignment="leading" spacing={2}><SwiftUIText modifiers={[lineLimit(1)]}>{account.name}</SwiftUIText><SwiftUIText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary'), lineLimit(1)]}>{`@${account.username}`}</SwiftUIText></SwiftUIVStack><SwiftUISpacer />{active ? <SwiftUIImage systemName="checkmark" size={15} color={theme.blue} /> : null}</SwiftUIHStack></SwiftUIButton>
    <SwiftUIMenu label="Account options" systemImage="ellipsis.circle" modifiers={[labelStyle('iconOnly'), buttonStyle('plain'), foregroundStyle('secondary'), accessibilityLabel(`${account.name} options`)]}><SwiftUIButton label="Sign Out" role="destructive" systemImage="rectangle.portrait.and.arrow.right" onPress={onSignOut} /></SwiftUIMenu>
  </SwiftUIHStack>;
}

function useSignedInAccounts() {
  const user = useSessionStore((state) => state.user);
  const accounts = useSessionStore((state) => state.accounts);
  return useMemo(() => !user || accounts.some((account) => account.id === user.id)
    ? accounts.map((account) => account.id === user?.id ? user : account)
    : [user, ...accounts], [accounts, user]);
}

export function AccountScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Account'>) {
  const theme = useAppTheme();
  const session = usePrototypeStore((state) => state.session);
  const instance = usePrototypeStore((state) => state.instance);
  const signOut = useSessionStore((state) => state.logout);
  const addAccount = useSessionStore((state) => state.addAccount);
  const switchAccount = useSessionStore((state) => state.switchAccount);
  const signOutAccount = useSessionStore((state) => state.signOutAccount);
  const signOutAll = useSessionStore((state) => state.logoutAll);
  const accounts = useSignedInAccounts();
  const twoFactorSupported = useSessionStore((state) => state.config?.capabilities.twoFactorAuth ?? false);
  const passkeysSupported = useSessionStore((state) => state.config?.capabilities.passkeys ?? false);
  const user = session.user;
  const canAddAccount = accounts.length < MAX_SIGNED_IN_ACCOUNTS;
  const accountLimitFooter = canAddAccount ? undefined : `You can be signed in to up to ${MAX_SIGNED_IN_ACCOUNTS} accounts.`;
  const instanceUrl = useSessionStore((state) => state.instanceUrl);
  const confirmSigningOut = (title: string, message: string, userIds: readonly string[], confirmLabel: string, run: () => void) => {
    void unsyncedEditsNote(instanceUrl, userIds).then((note) => showAlert(title, `${message}${note}`, [{ text: 'Cancel', style: 'cancel' }, { text: confirmLabel, style: 'destructive', onPress: run }]));
  };
  const confirmSignOut = () => confirmSigningOut('Sign out?', 'End this session on this device.', user ? [user.id] : [], 'Sign out', () => { void signOut(); });
  const switchTo = (account: User) => { if (account.id !== user?.id) void switchAccount(account.id).catch((error) => showAlert('Couldn’t switch account', error instanceof Error ? error.message : undefined)); };
  const add = () => { void addAccount().catch((error) => showAlert('Couldn’t add account', error instanceof Error ? error.message : undefined)); };
  const confirmSignOutAccount = (account: User) => account.id === user?.id ? confirmSignOut() : confirmSigningOut(`Sign out of ${account.name}?`, 'End this account’s session on this device.', [account.id], 'Sign out', () => { void signOutAccount(account.id).catch((error) => showAlert('Couldn’t sign out', error instanceof Error ? error.message : undefined)); });
  const confirmSignOutAll = () => confirmSigningOut('Sign out of all accounts?', 'End every account session on this device.', accounts.map((account) => account.id), 'Sign out all', () => { void signOutAll(); });

  if (Platform.OS === 'ios') return <SwiftUIHost modifiers={[tint(theme.blue)]} style={styles.flex}><SwiftUIForm>
    <SwiftUISection title="Profile">
      <SwiftUILabeledContent label="Name"><SwiftUIText>{user?.name ?? 'Pulpo Member'}</SwiftUIText></SwiftUILabeledContent>
      <SwiftUILabeledContent label="Email"><SwiftUIText modifiers={[foregroundStyle('secondary')]}>{user?.email ?? ''}</SwiftUIText></SwiftUILabeledContent>
      <NativeDestinationRow icon="person.crop.circle" title="Edit Profile" onPress={() => navigation.navigate('EditProfile')} />
    </SwiftUISection>
    <SwiftUISection title="Accounts" footer={accountLimitFooter ? <SwiftUIText modifiers={[foregroundStyle('secondary')]}>{accountLimitFooter}</SwiftUIText> : undefined}>
      {accounts.map((account) => <NativeAccountRow key={account.id} account={account} active={account.id === user?.id} onSwitch={() => switchTo(account)} onSignOut={() => confirmSignOutAccount(account)} />)}
      {canAddAccount ? <SwiftUIButton label="Add Account" systemImage="person.crop.circle.badge.plus" onPress={add} /> : null}
    </SwiftUISection>
    <SwiftUISection title="Security"><NativeDestinationRow icon="desktopcomputer" title="Devices" onPress={() => navigation.navigate('Devices')} /><NativeDestinationRow icon="lock.rotation" title="Change Password" onPress={() => navigation.navigate('ChangePassword')} />{passkeysSupported ? <NativeDestinationRow icon="person.badge.key" title="Passkeys" onPress={() => navigation.navigate('Passkeys')} /> : null}{twoFactorSupported ? <NativeDestinationRow icon="checkmark.shield" title="Two-Factor Authentication" onPress={() => navigation.navigate('TwoFactor')} /> : null}</SwiftUISection>
    <SwiftUISection title="Server"><NativeDestinationRow icon="network" title="Pulpo Instance" detail={instance.version} onPress={() => navigation.navigate('InstanceDetails')} /></SwiftUISection>
    <SwiftUISection title="Delete account"><NativeDestinationRow icon="trash" title="Delete Account" onPress={() => navigation.navigate('DeleteAccount')} /></SwiftUISection><SwiftUISection title="Session"><SwiftUIButton label="Sign Out" role="destructive" systemImage="rectangle.portrait.and.arrow.right" onPress={confirmSignOut} />{accounts.length > 1 ? <SwiftUIButton label="Sign Out of All Accounts" role="destructive" systemImage="rectangle.portrait.and.arrow.right" onPress={confirmSignOutAll} /> : null}</SwiftUISection>
  </SwiftUIForm></SwiftUIHost>;

  return <Screen><PageHeader title="Account" onBack={() => navigation.goBack()} /><SectionTitle>Profile</SectionTitle><Card><ListRow title="Name" value={user?.name ?? 'Pulpo Member'} /><ListRow title="Email" value={user?.email ?? ''} /><ListRow icon="person.crop.circle" title="Edit profile" last onPress={() => navigation.navigate('EditProfile')} /></Card>
    <SectionTitle>Accounts</SectionTitle>
    <Card>
      {accounts.map((account) => {
        const active = account.id === user?.id;
        return <ListRow key={account.id} leading={<ProfileAvatar size={40} user={account} />} title={account.name} detail={`@${account.username}`} onPress={active ? undefined : () => switchTo(account)}>
          {active ? <SymbolView name="checkmark" size={24} tintColor={theme.blue} accessibilityLabel="Current account" /> : null}
          <MaterialMenu icon="ellipsis" label={`${account.name} options`} actions={[{ label: 'Sign out', icon: 'rectangle.portrait.and.arrow.right', destructive: true, onPress: () => confirmSignOutAccount(account) }]} />
        </ListRow>;
      })}
      {canAddAccount ? <ListRow icon="plus" title="Add account" last onPress={add} /> : null}
    </Card>
    {accountLimitFooter ? <Text style={[styles.helper, { color: theme.secondary, marginTop: 8 }]}>{accountLimitFooter}</Text> : null}<SectionTitle>Security</SectionTitle><Card><ListRow icon="desktopcomputer" title="Devices" onPress={() => navigation.navigate('Devices')} /><ListRow icon="lock.rotation" title="Change password" last={!passkeysSupported && !twoFactorSupported} onPress={() => navigation.navigate('ChangePassword')} />{passkeysSupported ? <ListRow icon="person.badge.key" title="Passkeys" last={!twoFactorSupported} onPress={() => navigation.navigate('Passkeys')} /> : null}{twoFactorSupported ? <ListRow icon="checkmark.shield" title="Two-factor authentication" last onPress={() => navigation.navigate('TwoFactor')} /> : null}</Card><SectionTitle>Server</SectionTitle><Card><ListRow icon="network" title="Pulpo instance" value={instance.version} last onPress={() => navigation.navigate('InstanceDetails')} /></Card><SectionTitle>Delete account</SectionTitle><Card><ListRow icon="trash" title="Delete account" destructive last onPress={() => navigation.navigate('DeleteAccount')} /></Card><SectionTitle>Session</SectionTitle><Card><ListRow icon="rectangle.portrait.and.arrow.right" iconColor={theme.red} title="Sign out" destructive last={accounts.length < 2} onPress={confirmSignOut} />{accounts.length > 1 ? <ListRow icon="rectangle.portrait.and.arrow.right" iconColor={theme.red} title="Sign out of all accounts" destructive last onPress={confirmSignOutAll} /> : null}</Card></Screen>;
}

type PasskeyAction = 'list' | 'add' | 'rename' | 'delete';

export function PasskeysScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Passkeys'>) {
  const theme = useAppTheme();
  const instanceUrl = useSessionStore((state) => state.instanceUrl);
  const [data, setData] = useState<PasskeyList | null>(null);
  const [action, setAction] = useState<PasskeyAction>('list');
  const [selected, setSelected] = useState<PasskeySummary | null>(null);
  const [name, setName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [forceSafari, setForceSafari] = useState(false);
  useAccessibilityAnnouncement(error);
  const refresh = useCallback(() => mobileApi.passkeys().then(setData).catch((next) => setError(next instanceof Error ? next.message : 'Could not load passkeys.')), []);
  useEffect(() => { void refresh(); }, [refresh]);
  const reset = () => { setAction('list'); setSelected(null); setName(''); setCurrentPassword(''); setVerificationCode(''); setError(''); setForceSafari(false); };
  useSubpageBack(action !== 'list', reset);
  const fail = (next: unknown, fallback: string) => {
    if (next instanceof PasskeyCancelledError) return;
    setError(next instanceof Error ? next.message : fallback);
  };
  const registerInSafari = async () => {
    const { state } = await createPkceRequest();
    const { url } = await mobileApi.beginBrowserPasskeyRegistration(name.trim(), currentPassword, state, data?.requiresSecondFactor ? verificationCode : undefined);
    await openPasskeyEnrollment(url, state, instanceUrl);
  };
  const add = () => {
    setLoading(true); setError('');
    const execute = async () => {
      if (forceSafari || !canUseNativePasskeys(instanceUrl)) {
        await registerInSafari();
      } else {
        const ceremony = await mobileApi.beginPasskeyRegistration(name.trim(), currentPassword, data?.requiresSecondFactor ? verificationCode : undefined);
        let response;
        try {
          response = await nativeRegister(ceremony);
        } catch (next) {
          if (next instanceof PasskeyCancelledError) throw next;
          setForceSafari(true);
          setVerificationCode('');
          setError(`Native passkeys are not configured for this domain. ${data?.requiresSecondFactor ? 'Enter a fresh authenticator or recovery code, then continue securely in your browser.' : 'Continue securely in your browser.'}`);
          return;
        }
        await mobileApi.verifyPasskeyRegistration(ceremony.ceremonyToken, response);
      }
      reset();
      await refresh();
    };
    void execute().catch((next) => fail(next, 'Could not add passkey.')).finally(() => setLoading(false));
  };
  const rename = () => {
    if (!selected) return;
    setLoading(true); setError('');
    void mobileApi.renamePasskey(selected.id, name.trim()).then(() => { reset(); return refresh(); }).catch((next) => fail(next, 'Could not rename passkey.')).finally(() => setLoading(false));
  };
  const remove = () => {
    if (!selected) return;
    setLoading(true); setError('');
    void mobileApi.deletePasskey(selected.id, currentPassword, data?.requiresSecondFactor ? verificationCode : undefined).then(() => { reset(); return refresh(); }).catch((next) => fail(next, 'Could not delete passkey.')).finally(() => setLoading(false));
  };
  const sensitiveReady = Boolean(currentPassword && (!data?.requiresSecondFactor || verificationCode.length >= 6));
  const choose = (nextAction: PasskeyAction, passkey?: PasskeySummary) => { setAction(nextAction); setSelected(passkey ?? null); setName(passkey?.name ?? ''); setCurrentPassword(''); setVerificationCode(''); setError(''); setForceSafari(false); };

  const android = Platform.OS === 'android';
  const reload = () => { setError(''); return refresh(); };
  const passkeyDetail = (passkey: PasskeySummary) => `Added ${new Date(passkey.createdAt).toLocaleDateString()} · ${passkey.lastUsedAt ? `last used ${new Date(passkey.lastUsedAt).toLocaleDateString()}` : 'never used'}`;
  return <Screen onRefresh={action === 'list' ? reload : undefined}><PageHeader title="Passkeys" subtitle="Sign in without a password or authenticator code." onBack={() => action === 'list' ? navigation.goBack() : reset()} />
    {action === 'list' && <>
      <SectionTitle>{data ? `${data.passkeys.length} of 10 passkeys` : 'Passkeys'}</SectionTitle>
      {!data ? android ? error ? <LoadError title="Passkeys couldn’t load" message={error} onRetry={() => void reload()} /> : <LoadingState label="Loading passkeys" /> : <Text style={[styles.twoFactorHelp, { color: theme.secondary }]}>Loading…</Text>
        : data.passkeys.length === 0 ? <EmptyState icon="person.badge.key" title="No passkeys yet" detail="Add one to use device biometrics, a PIN, or a security key to sign in." />
          : <Card>{data.passkeys.map((passkey, index) => android
            ? <ListRow key={passkey.id} icon="person.badge.key" title={passkey.name} detail={passkeyDetail(passkey)}>
              <MaterialMenu icon="ellipsis" label={`${passkey.name} options`} actions={[{ label: 'Rename', icon: 'pencil', onPress: () => choose('rename', passkey) }, { label: 'Delete', icon: 'trash', destructive: true, onPress: () => choose('delete', passkey) }]} />
            </ListRow>
            : <ListRow key={passkey.id} icon="person.badge.key" title={passkey.name} detail={passkeyDetail(passkey)} last={index === data.passkeys.length - 1} onPress={() => Alert.alert(passkey.name, undefined, [{ text: 'Rename', onPress: () => choose('rename', passkey) }, { text: 'Delete', style: 'destructive', onPress: () => choose('delete', passkey) }, { text: 'Cancel', style: 'cancel' }])} />)}</Card>}
      {error && (data || !android) ? <Text accessibilityRole="alert" style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}
      <PrimaryButton label="Add passkey" icon="plus" disabled={!data || data.passkeys.length >= 10} onPress={() => choose('add')} />
    </>}
    {action === 'rename' && <><SectionTitle>Rename passkey</SectionTitle><Field label="Passkey name" maxLength={80} value={name} onChangeText={setName} />{error ? <Text accessibilityRole="alert" style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}<PrimaryButton label="Save name" loading={loading} disabled={!name.trim()} onPress={rename} /></>}
    {(action === 'add' || action === 'delete') && <><SectionTitle>{action === 'add' ? 'Add a passkey' : `Delete ${selected?.name ?? 'passkey'}`}</SectionTitle>{action === 'add' ? <Field label="Passkey name" maxLength={80} value={name} onChangeText={setName} /> : <Text style={[styles.twoFactorHelp, { color: theme.secondary }]}>You can still sign in with your password or another passkey.</Text>}<Field label="Current password" secureTextEntry autoComplete="current-password" value={currentPassword} onChangeText={setCurrentPassword} />{data?.requiresSecondFactor ? <Field label="Authenticator or recovery code" autoComplete="one-time-code" autoCapitalize="characters" value={verificationCode} onChangeText={(value) => setVerificationCode(value.toUpperCase())} /> : null}<Text style={[styles.helper, { color: theme.secondary }]}>This security change signs out your other devices. This device stays signed in.</Text>{error ? <Text accessibilityRole="alert" style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}<PrimaryButton label={action === 'add' ? forceSafari ? 'Continue in browser' : 'Add passkey' : 'Delete passkey'} variant={action === 'delete' ? 'destructive' : 'primary'} loading={loading} disabled={!sensitiveReady || (action === 'add' && !name.trim())} onPress={action === 'add' ? add : remove} /></>}
  </Screen>;
}

function NativePasswordField({ placeholder, value, onChange }: { placeholder: string; value: string; onChange: (value: string) => void }) {
  const theme = useAppTheme();
  const nativeText = useNativeState(value);
  useEffect(() => { if (nativeText.get() !== value) nativeText.set(value); }, [nativeText, value]);
  return <SwiftUISecureField text={nativeText} onTextChange={onChange}>
    <SwiftUISecureField.Placeholder><SwiftUIText modifiers={[foregroundStyle(theme.secondary)]}>{placeholder}</SwiftUIText></SwiftUISecureField.Placeholder>
  </SwiftUISecureField>;
}

export function ChangePasswordScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'ChangePassword'>) {
  const theme = useAppTheme();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const valid = Boolean(current && next.length >= 8 && next === confirmation);
  const buttonBackground = valid ? theme.blue : theme.disabledBackground;
  const buttonForeground = valid ? theme.accentText : theme.disabledText;
  const submit = () => {
    if (!valid || saving) return;
    setSaving(true);
    setError('');
    void mobileApi.changePassword(current, next).then(() => {
      if (Platform.OS === 'android') { showSnackbar({ message: 'Password updated. Your other sessions remain signed in.' }); navigation.goBack(); }
      else showAlert('Password updated', 'Your other sessions remain signed in.', [{ text: 'Done', onPress: () => navigation.goBack() }]);
    }).catch((cause) => {
      const message = cause instanceof Error ? cause.message : 'Could not update your password.';
      if (Platform.OS === 'android') setError(message);
      else showAlert('Couldn’t update password', cause instanceof Error ? cause.message : undefined);
    }).finally(() => setSaving(false));
  };

  if (Platform.OS === 'ios') return <SwiftUIHost modifiers={[tint(theme.blue)]} style={styles.flex}><SwiftUIForm><SwiftUISection title="Password" footer={<SwiftUIText modifiers={[foregroundStyle('secondary')]}>Use at least 8 characters. Other signed-in devices will remain active.</SwiftUIText>}><NativePasswordField placeholder="Current password" value={current} onChange={setCurrent} /><NativePasswordField placeholder="New password" value={next} onChange={setNext} /><NativePasswordField placeholder="Confirm new password" value={confirmation} onChange={setConfirmation} /></SwiftUISection><SwiftUISection><SwiftUIButton onPress={valid ? submit : undefined} modifiers={[buttonStyle('plain'), frame({ maxWidth: Infinity, minHeight: 44 }), background(buttonBackground, shapes.capsule()), contentShape(shapes.capsule()), accessibilityValue(valid ? 'Enabled' : 'Disabled'), accessibilityHint(valid ? 'Updates your password' : 'Enter your current password and matching new passwords to enable')]}><SwiftUIText modifiers={[foregroundStyle(buttonForeground), font({ textStyle: 'body', weight: 'semibold' })]}>Update Password</SwiftUIText></SwiftUIButton></SwiftUISection></SwiftUIForm></SwiftUIHost>;
  return <Screen><PageHeader title="Change Password" onBack={() => navigation.goBack()} /><Field label="Current password" secureTextEntry autoComplete="current-password" autoCapitalize="none" value={current} onChangeText={setCurrent} /><Field label="New password" secureTextEntry autoComplete="new-password" autoCapitalize="none" value={next} onChangeText={setNext} /><Field label="Confirm new password" secureTextEntry autoComplete="new-password" autoCapitalize="none" value={confirmation} onChangeText={setConfirmation} />{error ? <Text accessibilityRole="alert" style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}<Text style={[styles.helper, { color: theme.secondary, marginBottom: 16 }]}>Use at least 8 characters. Other signed-in devices will remain active.</Text><PrimaryButton label="Update password" disabled={!valid} loading={saving} onPress={submit} /></Screen>;
}

type TwoFactorAction = 'idle' | 'setup' | 'enroll' | 'recovery' | 'regenerate' | 'disable';

export function TwoFactorScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'TwoFactor'>) {
  const theme = useAppTheme();
  const accountEmail = useSessionStore((state) => state.user?.email);
  const instanceUrl = useSessionStore((state) => state.instanceUrl);
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [action, setAction] = useState<TwoFactorAction>('idle');
  const [enrollment, setEnrollment] = useState<TwoFactorEnrollment | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [confirmationCode, setConfirmationCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useAccessibilityAnnouncement(error);
  const refresh = useCallback(() => mobileApi.twoFactorStatus().then(setStatus).catch((next) => setError(next instanceof Error ? next.message : 'Could not load two-factor status.')), []);
  useEffect(() => { void refresh(); }, [refresh]);
  const reset = () => { setAction('idle'); setEnrollment(null); setRecoveryCodes([]); setCurrentPassword(''); setVerificationCode(''); setConfirmationCode(''); setError(''); };
  const android = Platform.OS === 'android';
  // Recovery codes are shown once, and Back is an easy edge swipe away on Android.
  const back = () => {
    if (!android || action !== 'recovery') { reset(); return; }
    showAlert('Leave without saving your recovery codes?', 'They won’t be shown again. You can generate new codes later, which replaces these.', [{ text: 'Stay', style: 'cancel' }, { text: 'Leave', style: 'destructive', onPress: reset }], { cancelable: true });
  };
  useSubpageBack(action !== 'idle', back);
  const fail = (next: unknown) => setError(next instanceof Error ? next.message : 'Could not update two-factor authentication.');
  const begin = () => {
    setLoading(true); setError('');
    void mobileApi.beginTwoFactorEnrollment(currentPassword, status?.enabled ? verificationCode : undefined)
      .then((value) => { setEnrollment(value); setVerificationCode(''); setAction('enroll'); })
      .catch(fail).finally(() => setLoading(false));
  };
  const confirm = () => {
    setLoading(true); setError('');
    void mobileApi.confirmTwoFactorEnrollment(confirmationCode)
      .then((value) => { setRecoveryCodes(value.recoveryCodes); setEnrollment(null); setAction('recovery'); return refresh(); })
      .catch(fail).finally(() => setLoading(false));
  };
  const change = () => {
    setLoading(true); setError('');
    const request = action === 'regenerate'
      ? mobileApi.regenerateTwoFactorRecoveryCodes(currentPassword, verificationCode).then((value) => { setRecoveryCodes(value.recoveryCodes); setAction('recovery'); })
      : mobileApi.disableTwoFactor(currentPassword, verificationCode).then(reset);
    void request.then(refresh).catch(fail).finally(() => setLoading(false));
  };
  // Android 13 and later confirm a copy themselves, with the secret's text hidden.
  const systemConfirmsCopy = Platform.OS === 'android' && Number(Platform.Version) >= 33;
  const copyCodes = () => { void copySensitiveText(recoveryCodes.join('\n')).then(() => {
    if (Platform.OS === 'android') { if (!systemConfirmsCopy) showSnackbar({ message: 'Recovery codes copied. Store them somewhere secure.' }); }
    else Alert.alert('Copied', 'Store the recovery codes somewhere secure.');
  }); };
  // Text only: a password manager or notes app keeps the codes, and no copy is left in app storage.
  const shareCodes = () => { void Share.share({ title: 'Pulpo recovery codes', message: [`Pulpo recovery codes${accountEmail ? ` for ${accountEmail}` : ''}`, instanceUrl, '', ...recoveryCodes].join('\n') }).catch(() => undefined); };
  const copyManualKey = (key: string) => { void copySensitiveText(key).then(() => { if (android && !systemConfirmsCopy) showSnackbar({ message: 'Setup key copied' }); }); };
  const openAuthenticator = (uri: string) => {
    void Linking.openURL(uri).catch(() => showSnackbar({ message: 'No authenticator app found. Install one, or scan the QR code from another device.' }));
  };

  return <Screen><PageHeader title="Two-Factor Authentication" onBack={() => action === 'idle' ? navigation.goBack() : back()} />
    {action === 'idle' && <><SectionTitle>Status</SectionTitle>{android && !status ? error ? <LoadError title="Two-factor status couldn’t load" message={error} onRetry={() => { setError(''); void refresh(); }} /> : <LoadingState label="Loading two-factor status" /> : <Card><ListRow icon={status?.enabled ? 'checkmark.shield.fill' : 'shield'} title={status?.enabled ? 'Enabled' : status ? 'Not enabled' : 'Loading…'} detail={status?.enabled ? `${status.recoveryCodesRemaining} recovery codes remaining` : 'Use an authenticator app for six-digit sign-in codes.'} last /></Card>}<SectionTitle>Security</SectionTitle><Card><ListRow icon="qrcode" title={status?.enabled ? 'Replace authenticator app' : 'Set up authenticator app'} onPress={() => setAction('setup')} last={!status?.enabled} />{status?.enabled ? <><ListRow icon="arrow.clockwise" title="Generate new recovery codes" onPress={() => setAction('regenerate')} /><ListRow icon="shield.slash" iconColor={theme.red} title="Disable two-factor authentication" destructive last onPress={() => setAction('disable')} /></> : null}</Card>{error && (status || !android) ? <Text style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}</>}
    {(action === 'setup' || action === 'regenerate' || action === 'disable') && <><SectionTitle>Confirm security change</SectionTitle><Field label="Current password" secureTextEntry autoComplete="current-password" value={currentPassword} onChangeText={setCurrentPassword} />{status?.enabled ? <Field label="Authenticator or recovery code" autoCapitalize="characters" autoComplete="one-time-code" value={verificationCode} onChangeText={(value) => setVerificationCode(value.toUpperCase())} /> : null}{error ? <Text style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}<PrimaryButton label={action === 'disable' ? 'Disable two-factor authentication' : action === 'regenerate' ? 'Generate recovery codes' : 'Continue'} variant={action === 'disable' ? 'destructive' : 'primary'} loading={loading} disabled={!currentPassword || (Boolean(status?.enabled) && verificationCode.length < 6)} onPress={action === 'setup' ? begin : change} /></>}
    {action === 'enroll' && enrollment && <><Text style={[styles.twoFactorHelp, { color: theme.secondary }]}>{android ? 'Add Pulpo to an authenticator app on this phone, or scan the QR code from another device.' : 'Scan this QR code in your authenticator app, or copy the manual key.'}</Text>{android ? <View style={styles.twoFactorOpen}><PrimaryButton label="Open in authenticator app" icon="arrow.up.forward.app" onPress={() => openAuthenticator(enrollment.otpauthUri)} /></View> : null}<Image source={{ uri: enrollment.qrCodeDataUrl }} accessibilityLabel="Authenticator enrollment QR code" style={styles.twoFactorQr} /><Card style={styles.twoFactorKey}><Text selectable style={[styles.twoFactorKeyText, { color: theme.text }]}>{enrollment.manualKey}</Text><PrimaryButton label="Copy manual key" variant="secondary" icon="doc.on.doc" onPress={() => copyManualKey(enrollment.manualKey)} /></Card><Field label="Six-digit authenticator code" autoComplete="one-time-code" keyboardType="number-pad" maxLength={6} value={confirmationCode} onChangeText={(value) => setConfirmationCode(value.replace(/\D/g, '').slice(0, 6))} />{error ? <Text style={[styles.twoFactorError, { color: theme.red }]}>{error}</Text> : null}<PrimaryButton label="Confirm and enable" loading={loading} disabled={confirmationCode.length !== 6} onPress={confirm} /></>}
    {action === 'recovery' && <><Text style={[styles.twoFactorHelp, { color: theme.secondary }]}>Save these codes now. Each can be used once and they will not be shown again.</Text><Card style={styles.twoFactorCodes}>{recoveryCodes.map((code) => <Text key={code} selectable style={[styles.twoFactorCode, { color: theme.text }]}>{code}</Text>)}</Card>{android ? <View style={styles.twoFactorCodeActions}><MaterialButton compact variant="secondary" icon="doc.on.doc" label="Copy" accessibilityLabel="Copy recovery codes" onPress={copyCodes} /><MaterialButton compact variant="secondary" icon="square.and.arrow.up" label="Share" accessibilityLabel="Share recovery codes" onPress={shareCodes} /></View> : <PrimaryButton label="Copy recovery codes" variant="secondary" icon="doc.on.doc" onPress={copyCodes} />}<PrimaryButton label="Done" onPress={reset} /></>}
  </Screen>;
}

export function InstanceDetailsScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'InstanceDetails'>) {
  const theme = useAppTheme();
  const instance = usePrototypeStore((state) => state.instance);
  const realtimeConnectionPhase = useRealtimeStore((state) => state.connectionPhase);
  const networkOffline = useNetworkOffline();
  const connectionLabel = networkOffline
    ? 'Offline'
    : realtimeConnectionPhase === 'connected' ? 'Connected'
      : realtimeConnectionPhase === 'reconnecting' ? 'Reconnecting' : 'Connecting';
  if (Platform.OS === 'ios') return <SwiftUIHost modifiers={[tint(theme.blue)]} style={styles.flex}><SwiftUIForm><SwiftUISection title="Connection"><SwiftUILabeledContent label="Status"><SwiftUIText>{connectionLabel}</SwiftUIText></SwiftUILabeledContent><SwiftUILabeledContent label="Name"><SwiftUIText>{instance.name}</SwiftUIText></SwiftUILabeledContent><SwiftUILabeledContent label="Version"><SwiftUIText>{instance.version}</SwiftUIText></SwiftUILabeledContent></SwiftUISection><SwiftUISection title="Endpoints"><SwiftUILabeledContent label="Server"><SwiftUIText modifiers={[foregroundStyle('secondary'), font({ textStyle: 'footnote' })]}>{instance.url}</SwiftUIText></SwiftUILabeledContent><SwiftUILabeledContent label="API"><SwiftUIText modifiers={[foregroundStyle('secondary'), font({ textStyle: 'footnote' })]}>{`${instance.url}/v1`}</SwiftUIText></SwiftUILabeledContent></SwiftUISection></SwiftUIForm></SwiftUIHost>;
  return <Screen><PageHeader title="Pulpo Instance" onBack={() => navigation.goBack()} /><Card><ListRow title="Status" value={connectionLabel} /><ListRow title="Name" value={instance.name} /><ListRow title="Version" value={instance.version} /><ListRow title="Server" detail={instance.url} /><ListRow title="API" detail={`${instance.url}/v1`} last /></Card></Screen>;
}

const preferenceSettingsSections: { id: SettingsSection; title: string; detail: string; icon: string }[] = [
  { id: 'general', title: 'General', detail: 'Theme and appearance', icon: 'slider.horizontal.3' },
  { id: 'interface', title: 'Interface', detail: 'Chat order, reasoning, haptics, and offline storage', icon: 'rectangle.3.group' },
  { id: 'personalization', title: 'Personalization', detail: 'Instructions, speech, and images', icon: 'sparkles' },
  ...(Platform.OS === 'ios' ? [] : [{ id: 'assistant' as const, title: 'Assistant & Phone', detail: 'Default assistant and phone tools', icon: 'iphone' }]),
  { id: 'data', title: 'Data Controls', detail: 'Storage and deletion', icon: 'externaldrive' },
];
const supportSettingsSections: { id: SettingsSection; title: string; detail: string; icon: string }[] = [
  { id: 'trash', title: 'Trash', detail: 'Retention and deleted chats and files', icon: 'trash' },
];
// Shown only on instances that bill usage. Where features/credits shows credits, it is Usage & Billing.
const usageSection = { id: 'usage', icon: 'gauge.with.dots.needle.33percent' } as const;

export function MemberSettingsScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Settings'>) {
  const theme = useAppTheme(); const session = usePrototypeStore((state) => state.session); const instance = usePrototypeStore((state) => state.instance);
  const usageLimits = useSessionStore((state) => state.config?.capabilities.usageLimits ?? false);
  const usageEntry = useUsageSettingsEntry();
  const open = (section: SettingsSection) => navigation.navigate('SettingsDetail', { section });
  if (Platform.OS === 'ios') return <SwiftUIHost modifiers={[tint(theme.blue)]} style={styles.flex}><SwiftUIForm><SwiftUISection><SwiftUIButton modifiers={[buttonStyle('plain'), foregroundStyle('primary')]} onPress={() => navigation.navigate('Account')}><SwiftUIHStack spacing={12} modifiers={[contentShape(shapes.rectangle())]}><SwiftUIRNHostView matchContents><ProfileAvatar size={42} /></SwiftUIRNHostView><SwiftUIVStack alignment="leading" spacing={2}><SwiftUIText modifiers={[font({ textStyle: 'headline' })]}>{session.user?.name ?? 'Pulpo Member'}</SwiftUIText><SwiftUIText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary')]}>{session.user?.email ?? ''}</SwiftUIText></SwiftUIVStack><SwiftUISpacer /><SwiftUIImage systemName="chevron.right" size={11} color={theme.tertiary} /></SwiftUIHStack></SwiftUIButton></SwiftUISection>{usageLimits ? <SwiftUISection title="Plan"><NativeSettingsLink icon={usageSection.icon} title={usageEntry.title} detail={usageEntry.detail} value={usageEntry.value} onPress={() => open(usageSection.id)} /></SwiftUISection> : null}<FriendsSettingsEntry onPress={() => navigation.navigate('Friends')} /><SwiftUISection title="Preferences">{preferenceSettingsSections.map((section) => <NativeSettingsLink key={section.id} icon={section.icon} title={section.title} detail={section.detail} onPress={() => open(section.id)} />)}</SwiftUISection><SwiftUISection title="Data and support">{supportSettingsSections.map((section) => <NativeSettingsLink key={section.id} icon={section.icon} title={section.title} detail={section.detail} onPress={() => open(section.id)} />)}</SwiftUISection></SwiftUIForm></SwiftUIHost>;
  return <Screen><PageHeader title="Settings" subtitle={new URL(instance.url).hostname} onBack={() => navigation.goBack()} />
    <AppPressable accessibilityRole="button" accessibilityLabel="Account" onPress={() => navigation.navigate('Account')} style={styles.profileCardTarget}><Card style={styles.profileCard}><ProfileAvatar size={48} /><View style={styles.flex}><Text style={[styles.profileName, { color: theme.text }]}>{session.user?.name ?? 'Pulpo Member'}</Text><Text style={[styles.profileEmail, { color: theme.secondary }]}>{session.user?.email}</Text></View></Card></AppPressable>
    <AppUpdateSettingsEntry />
    {usageLimits ? <><SectionTitle>Plan</SectionTitle><Card><ListRow icon={usageSection.icon} title={usageEntry.title} detail={usageEntry.detail} value={usageEntry.value} last onPress={() => open(usageSection.id)} /></Card></> : null}
    <FriendsSettingsEntry onPress={() => navigation.navigate('Friends')} />
    <SectionTitle>Preferences</SectionTitle><Card>{preferenceSettingsSections.map((section, index, list) => <ListRow key={section.id} icon={section.icon} title={section.title} detail={section.detail} last={index === list.length - 1} onPress={() => open(section.id)} />)}</Card>
    <SectionTitle>Data and support</SectionTitle><Card>{supportSettingsSections.map((section, index, list) => <ListRow key={section.id} icon={section.icon} title={section.title} detail={section.detail} last={index === list.length - 1} onPress={() => open(section.id)} />)}</Card>
    <AboutSettingsSection />
  </Screen>;
}

const settingTitles: Record<SettingsSection, string> = { general: 'General', interface: 'Interface', personalization: 'Personalization', assistant: 'Assistant & Phone', data: 'Data Controls', trash: 'Trash', usage: 'Usage' };

export function SettingsDetailScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'SettingsDetail'>) {
  const section = route.params.section;
  const theme = useAppTheme();
  const preferences = usePrototypeStore((state) => state.preferences);
  const setPreference = usePrototypeStore((state) => state.setPreference);
  const chats = usePrototypeStore((state) => state.chats);
  // The Keyboard section shows while a keyboard is attached, or Send with Enter was turned off elsewhere.
  const { hardwareKeyboard } = useInputDevices();
  const trashAllChats = usePrototypeStore((state) => state.trashAllChats);
  const queryClient = useQueryClient();
  // Pulling down on Usage reloads the plan and limits, which change as the user chats elsewhere.
  // Only the queries on screen: cached ones for other signed-in accounts would fetch with this session.
  const refreshUsage = () => queryClient.refetchQueries({ queryKey: ['usage-limits'], type: 'active' });
  // The trash is a folder of My files, as on the web.
  const openTrash = () => navigation.push('FilesFolder', { folderId: TRASH_FOLDER_ID, name: 'Trash' });
  const instanceUrl = useSessionStore((state) => state.instanceUrl);
  const userId = useSessionStore((state) => state.user?.id);
  const storage = useQuery({
    queryKey: ['attachment-usage', instanceUrl, userId],
    queryFn: () => apiRequest<{ usedBytes: number; limitBytes: number; remainingBytes: number }>('/api/attachments/usage'),
    enabled: section === 'data' && Boolean(userId),
  });
  const storageUsed = storage.data?.usedBytes ?? 0;
  const storageProgress = storage.data?.limitBytes ? Math.min(1, storageUsed / storage.data.limitBytes) : 0;
  const storageLabel = storage.data
    ? `${formatBytes(storageUsed)} of ${formatBytes(storage.data.limitBytes)}`
    : storage.isError || !userId
      ? 'Unavailable'
      : 'Loading…';
  const credits = useCreditsAvailable();
  const title = section === 'usage' && credits ? USAGE_AND_BILLING : settingTitles[section];
  useLayoutEffect(() => {
    if (Platform.OS === 'ios') navigation.setOptions({ title });
  }, [navigation, title]);
  const openShortcut = (shortcutId?: string) => navigation.navigate('PhoneShortcut', shortcutId ? { shortcutId } : undefined);
  const openSmartHome = () => navigation.navigate('PhoneSmartHome');
  const openDataControls = () => navigation.push('SettingsDetail', { section: 'data' });
  const appStorePlans = useAppStorePlans(section === 'usage');
  if (appStorePlans) return <AppStorePlans {...appStorePlans} />;
  if (Platform.OS === 'ios') return <SwiftUIHost key={section === 'data' ? storageLabel : section} modifiers={[tint(theme.blue)]} style={styles.flex}><SwiftUIForm modifiers={[scrollDismissesKeyboard('immediately')]}>
    {section === 'general' && <>
      <SwiftUISection title="Appearance">
        <NativeChoiceRow icon="circle.lefthalf.filled" title="Theme" value={preferences.theme} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }] as const} onChange={(value) => setPreference('theme', value)} />
      </SwiftUISection>
    </>}
    {section === 'interface' && <>
      <SwiftUISection title="Chat history" footer={<SwiftUIText modifiers={[foregroundStyle('secondary')]}>{chatOrderDetail}</SwiftUIText>}>
        <NativeChoiceRow icon="arrow.up.arrow.down" title="Chat order" value={preferences.chatSortMode} options={chatOrderOptions} onChange={(value) => setPreference('chatSortMode', value)} />
      </SwiftUISection>
      <SwiftUISection title="Conversation">
        <NativeToggleRow icon="text.bubble" title="Show prompt suggestions" detail="Show suggested prompts in new chats." value={preferences.showPromptSuggestions} onChange={(value) => setPreference('showPromptSuggestions', value)} />
        <NativeToggleRow icon="exclamationmark.bubble" title="Show model warnings" detail="Show notes from your administrator about the selected model." value={preferences.showModelWarnings} onChange={(value) => setPreference('showModelWarnings', value)} />
        <NativeToggleRow icon="brain.head.profile" title="Show reasoning" detail="Show expandable work details." value={preferences.showReasoning} onChange={(value) => setPreference('showReasoning', value)} />
        <NativeToggleRow icon="dollarsign.circle" title="Show response costs" detail={RESPONSE_COST_DETAIL} value={preferences.showResponseCost} onChange={(value) => setPreference('showResponseCost', value)} />
        <NativeToggleRow icon="iphone.radiowaves.left.and.right" title="Haptics" detail="Feedback for sends, menus, and completion." value={preferences.haptics} onChange={(value) => setPreference('haptics', value)} />
      </SwiftUISection>
      <SwiftUISection title="Offline storage">
        <SwiftUILabeledContent label="Chats kept on device"><SwiftUIText modifiers={[foregroundStyle('secondary')]}>{`${preferences.localChatLimit}`}</SwiftUIText></SwiftUILabeledContent>
        <SwiftUILabeledContent label="Attachment cache"><SwiftUIText modifiers={[foregroundStyle('secondary')]}>{`${preferences.attachmentCacheMb} MB`}</SwiftUIText></SwiftUILabeledContent>
      </SwiftUISection>
    </>}
    {section === 'personalization' && <><CustomInstructionsSettings /><SpeechSettings /><AgentSettings /><ImageGenerationSettings /></>}
    {section === 'usage' && <UsageLimitsSettings />}
    {section === 'data' && <>
      <SwiftUISection title="Memories">
        <NativeToggleRow icon="brain.head.profile" title="Memories" detail="Use your MEMORY.md profile and recall relevant context from eligible chats." value={preferences.memoryEnabled} onChange={(value) => setPreference('memoryEnabled', value)} />
      </SwiftUISection>
      <SwiftUISection title="Chat expiration" footer={<SwiftUIText modifiers={[foregroundStyle('secondary')]}>Move chats to Trash automatically unless saved within the selected period.</SwiftUIText>}>
        <NativeChoiceRow
          icon="hourglass"
          title="Automatic expiration"
          value={preferences.automaticChatExpiration}
          options={[{ value: 'disabled', label: 'Disabled' }, { value: '24h', label: '24 hours' }, { value: '7d', label: '7 days' }] as const}
          onChange={(value) => setPreference('automaticChatExpiration', value)}
        />
      </SwiftUISection>
      <SwiftUISection title="File storage" footer={<SwiftUIText modifiers={[foregroundStyle('secondary')]}>Uploaded files and model-created files count toward this allowance.</SwiftUIText>}>
        <SwiftUILabeledContent label="Storage used"><SwiftUIText>{storageLabel}</SwiftUIText></SwiftUILabeledContent>
        <SwiftUIProgressView value={storageProgress} />
      </SwiftUISection>
      <SwiftUISection title="Danger zone"><SwiftUIButton label="Trash all chats" role="destructive" systemImage="trash" onPress={() => Alert.alert('Trash all chats?', 'Chats remain recoverable according to your trash retention setting.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Trash all', style: 'destructive', onPress: trashAllChats }])} /></SwiftUISection>
    </>}
    {section === 'trash' && <>
      <SwiftUISection title="Retention" footer={<SwiftUIText modifiers={[foregroundStyle('secondary')]}>{retentionFooter}</SwiftUIText>}>
        <NativeChoiceRow icon="clock" title="Keep trashed items" value={preferences.trashRetention} options={retentionOptions} onChange={(value) => setPreference('trashRetention', value)} />
      </SwiftUISection>
      <SwiftUISection><NativeSettingsLink icon="trash" title="Open Trash" detail="Restore or delete trashed chats and files" onPress={openTrash} /></SwiftUISection>
    </>}
  </SwiftUIForm></SwiftUIHost>;
  return <Screen onRefresh={section === 'usage' ? refreshUsage : undefined}><PageHeader title={title} onBack={() => navigation.goBack()} />
    {section === 'general' && <><SectionTitle>Appearance</SectionTitle><Card><View style={{ padding: 16 }}><Segmented label="Appearance" options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }] as const} value={preferences.theme} onChange={(value) => setPreference('theme', value)} /></View></Card></>}
    {section === 'interface' && <><SectionTitle>Chat history</SectionTitle><Card><ListRow icon="arrow.up.arrow.down" iconColor={theme.blue} title="Chat order" detail={chatOrderDetail} value={preferences.chatSortMode === 'recent' ? 'Recent' : 'Default'} last onPress={() => showActions('Chat order', chatOrderOptions.map((option) => ({ label: option.label, selected: preferences.chatSortMode === option.value, onPress: () => setPreference('chatSortMode', option.value) })))} /></Card><SectionTitle>Conversation</SectionTitle><Card><Toggle title="Show prompt suggestions" detail="Show suggested prompts in new chats." value={preferences.showPromptSuggestions} onChange={(value) => setPreference('showPromptSuggestions', value)} /><Toggle title="Show model warnings" detail="Show notes from your administrator about the selected model." value={preferences.showModelWarnings} onChange={(value) => setPreference('showModelWarnings', value)} /><Toggle title="Show reasoning" detail="Show expandable work details." value={preferences.showReasoning} onChange={(value) => setPreference('showReasoning', value)} /><Toggle title="Show response costs" detail={RESPONSE_COST_DETAIL} value={preferences.showResponseCost} onChange={(value) => setPreference('showResponseCost', value)} /><Toggle title="Haptics" detail="Feedback for sends, menus, and completion." value={preferences.haptics} onChange={(value) => setPreference('haptics', value)} last /></Card>{hardwareKeyboard || !preferences.sendWithEnter ? <><SectionTitle>Keyboard</SectionTitle><Card><Toggle title="Send with Enter" detail="Press Shift+Enter to add a new line. Ctrl+Enter still sends when this is off." value={preferences.sendWithEnter} onChange={(value) => setPreference('sendWithEnter', value)} last={!hardwareKeyboard} />{hardwareKeyboard ? <ListRow title="Keyboard shortcuts" detail="See the shortcuts for Pulpo and your device." last onPress={showKeyboardShortcuts} /> : null}</Card></> : null}<SectionTitle>Offline storage</SectionTitle><Card><ListRow title="Chats kept on device" detail="Recent chats remain instantly available." value={`${preferences.localChatLimit}`} /><ListRow title="Attachment cache" detail="Maximum local file data." value={`${preferences.attachmentCacheMb} MB`} last /></Card></>}
    {section === 'personalization' && <><CustomInstructionsSettings /><SpeechSettings /><AgentSettings /><ImageGenerationSettings /></>}
    {section === 'assistant' && <AssistantSettings onOpenDataControls={openDataControls} onEditShortcut={openShortcut} onConfigureSmartHome={openSmartHome} />}
    {section === 'usage' && <UsageLimitsSettings />}
    {section === 'data' && <><SectionTitle>Memories</SectionTitle><Card><Toggle title="Memories" detail="Use your MEMORY.md profile and recall relevant context from eligible chats." value={preferences.memoryEnabled} onChange={(value) => setPreference('memoryEnabled', value)} last /></Card><SectionTitle>Chat expiration</SectionTitle><Card><ListRow icon="hourglass" iconColor={theme.green} title="Automatic expiration" detail="Move chats to Trash automatically unless saved within the selected period." value={EXPIRATION_LABELS[preferences.automaticChatExpiration]} last onPress={() => showActions('Automatic chat expiration', (['disabled', '24h', '7d'] as const).map((option) => ({ label: EXPIRATION_LABELS[option], selected: preferences.automaticChatExpiration === option, onPress: () => setPreference('automaticChatExpiration', option) })))} /></Card><SectionTitle>File storage</SectionTitle><Card style={styles.storage}><View style={styles.storageLine}><Text style={[styles.storageTitle, { color: theme.text }]}>{storageLabel}</Text><Text style={[styles.storagePercent, { color: theme.secondary }]}>{`${Math.round(storageProgress * 100)}%`}</Text></View><View style={[styles.storageTrack, { backgroundColor: theme.fillStrong }]}><View style={[styles.storageBar, { backgroundColor: theme.blue, width: `${storageProgress * 100}%` }]} /></View><Text style={[styles.helper, { color: theme.secondary }]}>Uploaded files and model-created files count toward this allowance.</Text></Card><SectionTitle>Danger zone</SectionTitle><Card><ListRow icon="trash" iconColor={theme.red} title="Trash all chats" detail={`${chats.filter((chat) => chat.deletedAt === null).length} active chats`} destructive last onPress={() => showAlert('Trash all chats?', 'Chats remain recoverable according to your trash retention setting.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Trash all', style: 'destructive', onPress: trashAllChats }])} /></Card></>}
    {section === 'trash' && <><SectionTitle>Retention</SectionTitle><Card><ListRow icon="clock" iconColor={theme.blue} title="Keep trashed items" detail={retentionFooter} value={TRASH_RETENTION_LABELS[preferences.trashRetention]} last onPress={() => showActions('Trash retention', retentionOptions.map((option) => ({ label: option.label, selected: preferences.trashRetention === option.value, onPress: () => setPreference('trashRetention', option.value) })))} /></Card><SectionTitle>Trashed items</SectionTitle><Card><ListRow icon="trash" iconColor={theme.red} title="Open trash" detail="Restore or delete trashed chats and files" last onPress={openTrash} /></Card></>}
  </Screen>;
}

function Toggle({ title, detail, value, onChange, last = false }: { title: string; detail?: string; value: boolean; onChange: (value: boolean) => void; last?: boolean }) {
  if (Platform.OS === 'android') return <MaterialToggleRow title={title} detail={detail} value={value} onChange={onChange} />;
  return <ListRow title={title} detail={detail} last={last}><NativeSwitch label={title} value={value} onChange={onChange} /></ListRow>;
}

const AGENT_FILES_ASK_DETAIL = 'When off, the agent can browse all of your Files without asking. Changes to items you didn’t mention still wait for your review.';
const QUIZZES_DETAIL = 'Let models create interactive quizzes and flashcards when you ask for them.';

/** Account-wide Agent settings shared with the web’s Agent settings tab. */
function AgentSettings() {
  const filesEnabled = useFilesEnabled();
  const ask = usePrototypeStore((state) => state.preferences.agentFilesAskBeforeBrowsing);
  const quizzes = usePrototypeStore((state) => state.preferences.quizzesEnabled);
  const setPreference = usePrototypeStore((state) => state.setPreference);
  const changeAsk = (value: boolean) => setPreference('agentFilesAskBeforeBrowsing', value);
  const changeQuizzes = (value: boolean) => setPreference('quizzesEnabled', value);
  if (Platform.OS === 'ios') return <SwiftUISection title="Agent">
    {filesEnabled && <NativeToggleRow icon="folder.badge.questionmark" title="Ask before the agent looks through Files" detail={AGENT_FILES_ASK_DETAIL} value={ask} onChange={changeAsk} />}
    <NativeToggleRow icon="checklist" title="Interactive quizzes" detail={QUIZZES_DETAIL} value={quizzes} onChange={changeQuizzes} />
  </SwiftUISection>;
  return <><SectionTitle>Agent</SectionTitle><Card>
    {filesEnabled && <Toggle title="Ask before the agent looks through Files" detail={AGENT_FILES_ASK_DETAIL} value={ask} onChange={changeAsk} />}
    <Toggle title="Interactive quizzes" detail={QUIZZES_DETAIL} value={quizzes} onChange={changeQuizzes} last />
  </Card></>;
}

const RESPONSE_COST_DETAIL = 'Show the cost of each assistant response with its token counts.';

const chatOrderOptions = [{ value: 'default', label: 'Default' }, { value: 'recent', label: 'Recent' }] as const;
const chatOrderDetail = 'Default keeps your manual order. Recent lists unfiled chats by last activity.';

const retentionOptions = (Object.keys(TRASH_RETENTION_LABELS) as TrashRetention[]).map((value) => ({ value, label: TRASH_RETENTION_LABELS[value] }));
const retentionFooter = 'Chats and files are permanently removed after this period. Files stay at least 24 hours.';

const styles = StyleSheet.create({
  flex: { flex: 1 }, helper: { fontSize: 12, lineHeight: 18 },
  // Clips the ripple to the Material card's 12 dp corners.
  profileCardTarget: { borderRadius: Platform.OS === 'android' ? 12 : undefined },
  profileCard: { flexDirection: 'row', alignItems: 'center', padding: 15, gap: 12 }, profileName: { fontSize: 16, fontWeight: '700' }, profileEmail: { fontSize: 12, marginTop: 3 }, storage: { padding: 15 }, storageLine: { flexDirection: 'row', justifyContent: 'space-between' }, storageTitle: { fontSize: 14, fontWeight: '700' }, storagePercent: { fontSize: 12 }, storageTrack: { height: 8, borderRadius: 4, overflow: 'hidden', marginVertical: 11 }, storageBar: { height: 8, borderRadius: 4 },
  twoFactorHelp: { fontSize: 14, lineHeight: 20, marginVertical: 12 }, twoFactorError: { fontSize: 13, lineHeight: 18, marginVertical: 8 }, twoFactorQr: { width: 240, height: 240, alignSelf: 'center', borderRadius: 16, backgroundColor: '#ffffff', marginBottom: 16 }, twoFactorKey: { padding: 14, gap: 12, marginBottom: 16 }, twoFactorKeyText: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13, textAlign: 'center' }, twoFactorCodes: { padding: 18, flexDirection: 'row', flexWrap: 'wrap', marginVertical: 14 }, twoFactorCodeActions: { flexDirection: 'row', justifyContent: 'center', gap: 12, marginBottom: 16 }, twoFactorOpen: { marginBottom: 16 }, twoFactorCode: { width: '50%', fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 14, lineHeight: 28, textAlign: 'center' },
});
