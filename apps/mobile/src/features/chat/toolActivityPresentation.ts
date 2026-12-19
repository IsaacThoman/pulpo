import { agentPathName, pulpoFilesCommand } from '@pulpo/client-core/files';
import type { LucideIcon } from 'lucide-react-native';
import AlarmClock from 'lucide-react-native/icons/alarm-clock';
import AppWindow from 'lucide-react-native/icons/app-window';
import Bell from 'lucide-react-native/icons/bell';
import BellRing from 'lucide-react-native/icons/bell-ring';
import Calendar from 'lucide-react-native/icons/calendar';
import Camera from 'lucide-react-native/icons/camera';
import Clipboard from 'lucide-react-native/icons/clipboard';
import Contact from 'lucide-react-native/icons/contact';
import ExternalLink from 'lucide-react-native/icons/external-link';
import FileDiff from 'lucide-react-native/icons/file-diff';
import FilePenLine from 'lucide-react-native/icons/file-pen-line';
import FilePlus from 'lucide-react-native/icons/file-plus';
import FileText from 'lucide-react-native/icons/file-text';
import FolderDown from 'lucide-react-native/icons/folder-down';
import FolderInput from 'lucide-react-native/icons/folder-input';
import FolderOpen from 'lucide-react-native/icons/folder-open';
import FolderPlus from 'lucide-react-native/icons/folder-plus';
import FolderSearch from 'lucide-react-native/icons/folder-search';
import FolderUp from 'lucide-react-native/icons/folder-up';
import Globe from 'lucide-react-native/icons/globe';
import HeartPulse from 'lucide-react-native/icons/heart-pulse';
import Home from 'lucide-react-native/icons/house';
import Hourglass from 'lucide-react-native/icons/hourglass';
import Image from 'lucide-react-native/icons/image';
import Keyboard from 'lucide-react-native/icons/keyboard';
import List from 'lucide-react-native/icons/list';
import MapPin from 'lucide-react-native/icons/map-pin';
import MessageSquare from 'lucide-react-native/icons/message-square';
import Mouse from 'lucide-react-native/icons/mouse';
import MousePointerClick from 'lucide-react-native/icons/mouse-pointer-click';
import Move from 'lucide-react-native/icons/move';
import Music from 'lucide-react-native/icons/music';
import Navigation from 'lucide-react-native/icons/navigation';
import Paperclip from 'lucide-react-native/icons/paperclip';
import Phone from 'lucide-react-native/icons/phone';
import PhoneCall from 'lucide-react-native/icons/phone-call';
import Podcast from 'lucide-react-native/icons/mic-signal';
import Search from 'lucide-react-native/icons/search';
import Settings from 'lucide-react-native/icons/settings';
import Share2 from 'lucide-react-native/icons/share-2';
import Smartphone from 'lucide-react-native/icons/smartphone';
import Terminal from 'lucide-react-native/icons/terminal';
import TextCursorInput from 'lucide-react-native/icons/text-cursor-input';
import Timer from 'lucide-react-native/icons/timer';
import Trash2 from 'lucide-react-native/icons/trash-2';
import UserPlus from 'lucide-react-native/icons/user-plus';
import Wrench from 'lucide-react-native/icons/wrench';
import Zap from 'lucide-react-native/icons/zap';

type ToolActivityPresentation = {
  icon: LucideIcon;
  label: string;
};

const presentations: Record<string, ToolActivityPresentation> = {
  read: { icon: FileText, label: 'Reading a file…' },
  generate_image: { icon: Image, label: 'Generating an image…' },
  view_image: { icon: Image, label: 'Viewing an image…' },
  bash: { icon: Terminal, label: 'Running bash…' },
  // A full-access run on a Windows computer names its shell tool `powershell`.
  powershell: { icon: Terminal, label: 'Running PowerShell…' },
  write: { icon: FilePlus, label: 'Writing a file…' },
  edit: { icon: FilePenLine, label: 'Editing a file…' },
  ls: { icon: List, label: 'Listing files…' },
  find: { icon: FolderSearch, label: 'Finding files…' },
  grep: { icon: Search, label: 'Searching files…' },
  attach_file: { icon: Paperclip, label: 'Attaching a file…' },
  web_search: { icon: Search, label: 'Searching the web…' },
  web_fetch: { icon: Globe, label: 'Fetching a webpage…' },
  update_memory: { icon: FilePenLine, label: 'Updating memory…' },
  files_list: { icon: FolderOpen, label: 'Looking through your files…' },
  files_read: { icon: FileText, label: 'Reading a document…' },
  files_write: { icon: FilePlus, label: 'Writing a document…' },
  files_edit: { icon: FilePenLine, label: 'Editing a document…' },
  files_create_folder: { icon: FolderPlus, label: 'Creating a folder…' },
  // Phone tools: the app runs these on the user's phone (features/phone-tools).
  calendar_list_events: { icon: Calendar, label: 'Checking your calendar…' },
  calendar_create_event: { icon: Calendar, label: 'Creating a calendar event…' },
  calendar_update_event: { icon: Calendar, label: 'Updating a calendar event…' },
  calendar_delete_event: { icon: Calendar, label: 'Deleting a calendar event…' },
  alarm_set: { icon: AlarmClock, label: 'Setting an alarm…' },
  alarm_dismiss: { icon: AlarmClock, label: 'Dismissing an alarm…' },
  alarm_snooze: { icon: AlarmClock, label: 'Snoozing an alarm…' },
  timer_set: { icon: Timer, label: 'Setting a timer…' },
  timer_dismiss: { icon: Timer, label: 'Dismissing a timer…' },
  alarms_open: { icon: AlarmClock, label: 'Opening alarms…' },
  timers_open: { icon: Timer, label: 'Opening timers…' },
  contacts_search: { icon: Contact, label: 'Searching your contacts…' },
  device_status: { icon: Smartphone, label: 'Checking device status…' },
  device_control: { icon: Smartphone, label: 'Changing a device setting…' },
  location_get: { icon: MapPin, label: 'Checking your location…' },
  clipboard_read: { icon: Clipboard, label: 'Reading your clipboard…' },
  clipboard_write: { icon: Clipboard, label: 'Copying to your clipboard…' },
  maps_navigate: { icon: Navigation, label: 'Opening directions…' },
  call_prepare: { icon: Phone, label: 'Preparing a call…' },
  message_draft: { icon: MessageSquare, label: 'Drafting a message…' },
  open_url: { icon: ExternalLink, label: 'Opening a link…' },
  app_open: { icon: Smartphone, label: 'Opening an app…' },
  apps_list: { icon: AppWindow, label: 'Checking installed apps…' },
  call_start: { icon: PhoneCall, label: 'Calling…' },
  share_text: { icon: Share2, label: 'Sharing a message…' },
  camera_open: { icon: Camera, label: 'Opening the camera…' },
  contacts_add: { icon: UserPlus, label: 'Adding a contact…' },
  settings_panel: { icon: Settings, label: 'Opening settings…' },
  media_play: { icon: Music, label: 'Playing music…' },
  health_read: { icon: HeartPulse, label: 'Reading health data…' },
  screen_time_read: { icon: Hourglass, label: 'Checking screen time…' },
  notifications_read: { icon: BellRing, label: 'Reading notifications…' },
  notification_reply: { icon: MessageSquare, label: 'Replying to a notification…' },
  notification_dismiss: { icon: Bell, label: 'Dismissing notifications…' },
  media_now_playing: { icon: Music, label: 'Checking what is playing…' },
  smart_home_list: { icon: Home, label: 'Checking smart home devices…' },
  smart_home_call: { icon: Home, label: 'Controlling smart home…' },
  sms_send: { icon: MessageSquare, label: 'Sending an SMS…' },
  sms_read: { icon: MessageSquare, label: 'Reading SMS messages…' },
  call_log_read: { icon: Phone, label: 'Checking recent calls…' },
  phone_screen_view: { icon: Smartphone, label: 'Looking at your screen…' },
  phone_screen_tap: { icon: MousePointerClick, label: 'Tapping on your screen…' },
  phone_screen_type: { icon: Keyboard, label: 'Typing on your screen…' },
  phone_screen_swipe: { icon: Move, label: 'Swiping your screen…' },
  phone_screen_action: { icon: Smartphone, label: 'Navigating your phone…' },
  reminders_list: { icon: Bell, label: 'Checking your reminders…' },
  reminders_create: { icon: Bell, label: 'Creating a reminder…' },
  reminders_complete: { icon: Bell, label: 'Completing a reminder…' },
  reminders_delete: { icon: Bell, label: 'Deleting a reminder…' },
  custom_shortcut_run: { icon: Zap, label: 'Running a shortcut…' },
};

const SHARE_APPS: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram', signal: 'Signal', messenger: 'Messenger' };

/** Phone tools whose label names the app or kind of media they open. */
function phoneToolPresentation(tool: string, args: unknown): ToolActivityPresentation | null {
  const record = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  if (tool === 'share_text') {
    const app = typeof record.app === 'string' ? SHARE_APPS[record.app] : undefined;
    return app ? { icon: Share2, label: `Opening ${app}…` } : null;
  }
  if (tool === 'media_play' && record.kind === 'podcast') return { icon: Podcast, label: 'Playing a podcast…' };
  return null;
}

/** What a `pulpo files` command in the agent's bash does, as the web labels it. */
function filesCommandPresentation(command: string): ToolActivityPresentation | null {
  const parsed = pulpoFilesCommand(command);
  if (!parsed) return null;
  const name = parsed.path ? agentPathName(parsed.path) : null;
  switch (parsed.subcommand) {
    case 'ls':
    case 'tree': return { icon: FolderOpen, label: 'Looking through your files…' };
    case 'cat': return { icon: FileText, label: name ? `Reading ${name}…` : 'Reading a file…' };
    case 'grep': return { icon: Search, label: 'Searching your files…' };
    case 'pull': return { icon: FolderDown, label: 'Copying from Files…' };
    case 'push': return { icon: FolderUp, label: 'Saving to Files…' };
    case 'status': return { icon: FileDiff, label: 'Checking for changes…' };
    case 'mkdir': return { icon: FolderPlus, label: 'Creating a folder…' };
    case 'mv': return { icon: FolderInput, label: name ? `Moving ${name}…` : 'Moving an item…' };
    case 'rm': return { icon: Trash2, label: name ? `Moving ${name} to the trash…` : 'Moving an item to the trash…' };
    default: return { icon: FolderOpen, label: 'Working with your files…' };
  }
}

/** The app tools of a full-access run on the user's computer, labelled as the web labels them. */
function appToolPresentation(tool: string, args: unknown): ToolActivityPresentation | null {
  const app = args && typeof args === 'object' ? (args as { app?: unknown }).app : undefined;
  const trimmed = typeof app === 'string' ? app.trim() : '';
  const name = trimmed.length > 40 ? `${trimmed.slice(0, 39)}…` : trimmed;
  switch (tool) {
    case 'app_list': return { icon: AppWindow, label: 'Checking which apps are open…' };
    case 'app_view': return { icon: AppWindow, label: name ? `Looking at ${name}…` : 'Looking at an app…' };
    case 'app_click': return { icon: MousePointerClick, label: name ? `Clicking in ${name}…` : 'Clicking in an app…' };
    case 'app_type': return { icon: Keyboard, label: name ? `Typing in ${name}…` : 'Typing in an app…' };
    case 'app_key': return { icon: Keyboard, label: name ? `Pressing keys in ${name}…` : 'Pressing keys in an app…' };
    case 'app_scroll': return { icon: Mouse, label: name ? `Scrolling in ${name}…` : 'Scrolling in an app…' };
    case 'app_drag': return { icon: Move, label: name ? `Dragging in ${name}…` : 'Dragging in an app…' };
    case 'app_set_value': return { icon: TextCursorInput, label: name ? `Filling in a field in ${name}…` : 'Filling in a field…' };
    default: return null;
  }
}

export function toolActivityPresentation(name?: string, args?: unknown): ToolActivityPresentation {
  const command = name === 'bash' && args && typeof args === 'object' ? (args as { command?: unknown }).command : undefined;
  const files = typeof command === 'string' ? filesCommandPresentation(command) : null;
  if (files) return files;
  const app = name?.startsWith('app_') ? appToolPresentation(name, args) : null;
  if (app) return app;
  const phone = name === 'share_text' || name === 'media_play' ? phoneToolPresentation(name, args) : null;
  if (phone) return phone;
  return name && presentations[name]
    ? presentations[name]
    : { icon: Wrench, label: 'Working…' };
}
