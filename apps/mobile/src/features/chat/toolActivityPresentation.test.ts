import { describe, expect, it, vi } from 'vitest';
import { toolActivityPresentation } from './toolActivityPresentation';

const icons = vi.hoisted(() => ({
  AlarmClock: Symbol('AlarmClock'),
  AppWindow: Symbol('AppWindow'),
  Bell: Symbol('Bell'),
  BellRing: Symbol('BellRing'),
  Calendar: Symbol('Calendar'),
  Camera: Symbol('Camera'),
  Clipboard: Symbol('Clipboard'),
  Contact: Symbol('Contact'),
  ExternalLink: Symbol('ExternalLink'),
  Keyboard: Symbol('Keyboard'),
  MapPin: Symbol('MapPin'),
  MessageSquare: Symbol('MessageSquare'),
  Mouse: Symbol('Mouse'),
  MousePointerClick: Symbol('MousePointerClick'),
  Move: Symbol('Move'),
  Music: Symbol('Music'),
  Navigation: Symbol('Navigation'),
  Phone: Symbol('Phone'),
  PhoneCall: Symbol('PhoneCall'),
  Podcast: Symbol('Podcast'),
  Settings: Symbol('Settings'),
  Share2: Symbol('Share2'),
  Smartphone: Symbol('Smartphone'),
  TextCursorInput: Symbol('TextCursorInput'),
  Timer: Symbol('Timer'),
  FileDiff: Symbol('FileDiff'),
  FolderDown: Symbol('FolderDown'),
  FolderInput: Symbol('FolderInput'),
  FolderUp: Symbol('FolderUp'),
  Trash2: Symbol('Trash2'),
  UserPlus: Symbol('UserPlus'),
  FilePenLine: Symbol('FilePenLine'),
  FilePlus: Symbol('FilePlus'),
  FileText: Symbol('FileText'),
  FolderOpen: Symbol('FolderOpen'),
  FolderPlus: Symbol('FolderPlus'),
  FolderSearch: Symbol('FolderSearch'),
  Globe: Symbol('Globe'),
  HeartPulse: Symbol('HeartPulse'),
  Home: Symbol('Home'),
  Hourglass: Symbol('Hourglass'),
  Image: Symbol('Image'),
  List: Symbol('List'),
  Paperclip: Symbol('Paperclip'),
  Search: Symbol('Search'),
  Terminal: Symbol('Terminal'),
  Wrench: Symbol('Wrench'),
  Zap: Symbol('Zap'),
}));

vi.mock('lucide-react-native', () => icons);

describe('toolActivityPresentation', () => {
  it.each([
    ['read', 'Reading a file…', icons.FileText],
    ['view_image', 'Viewing an image…', icons.Image],
    ['generate_image', 'Generating an image…', icons.Image],
    ['bash', 'Running bash…', icons.Terminal],
    ['powershell', 'Running PowerShell…', icons.Terminal],
    ['write', 'Writing a file…', icons.FilePlus],
    ['edit', 'Editing a file…', icons.FilePenLine],
    ['ls', 'Listing files…', icons.List],
    ['find', 'Finding files…', icons.FolderSearch],
    ['grep', 'Searching files…', icons.Search],
    ['attach_file', 'Attaching a file…', icons.Paperclip],
    ['web_search', 'Searching the web…', icons.Search],
    ['web_fetch', 'Fetching a webpage…', icons.Globe],
    ['update_memory', 'Updating memory…', icons.FilePenLine],
    ['files_list', 'Looking through your files…', icons.FolderOpen],
    ['files_read', 'Reading a document…', icons.FileText],
    ['files_write', 'Writing a document…', icons.FilePlus],
    ['files_edit', 'Editing a document…', icons.FilePenLine],
    ['files_create_folder', 'Creating a folder…', icons.FolderPlus],
    ['calendar_list_events', 'Checking your calendar…', icons.Calendar],
    ['alarm_set', 'Setting an alarm…', icons.AlarmClock],
    ['timer_set', 'Setting a timer…', icons.Timer],
    ['contacts_search', 'Searching your contacts…', icons.Contact],
    ['maps_navigate', 'Opening directions…', icons.Navigation],
    ['call_prepare', 'Preparing a call…', icons.Phone],
    ['device_control', 'Changing a device setting…', icons.Smartphone],
    ['reminders_create', 'Creating a reminder…', icons.Bell],
    ['custom_shortcut_run', 'Running a shortcut…', icons.Zap],
    ['call_start', 'Calling…', icons.PhoneCall],
    ['share_text', 'Sharing a message…', icons.Share2],
    ['camera_open', 'Opening the camera…', icons.Camera],
    ['contacts_add', 'Adding a contact…', icons.UserPlus],
    ['settings_panel', 'Opening settings…', icons.Settings],
    ['media_play', 'Playing music…', icons.Music],
    ['health_read', 'Reading health data…', icons.HeartPulse],
    ['screen_time_read', 'Checking screen time…', icons.Hourglass],
    ['notifications_read', 'Reading notifications…', icons.BellRing],
    ['notification_reply', 'Replying to a notification…', icons.MessageSquare],
    ['notification_dismiss', 'Dismissing notifications…', icons.Bell],
    ['media_now_playing', 'Checking what is playing…', icons.Music],
    ['apps_list', 'Checking installed apps…', icons.AppWindow],
    ['alarm_dismiss', 'Dismissing an alarm…', icons.AlarmClock],
    ['alarm_snooze', 'Snoozing an alarm…', icons.AlarmClock],
    ['timer_dismiss', 'Dismissing a timer…', icons.Timer],
    ['smart_home_list', 'Checking smart home devices…', icons.Home],
    ['smart_home_call', 'Controlling smart home…', icons.Home],
    ['sms_send', 'Sending an SMS…', icons.MessageSquare],
    ['sms_read', 'Reading SMS messages…', icons.MessageSquare],
    ['call_log_read', 'Checking recent calls…', icons.Phone],
    ['phone_screen_view', 'Looking at your screen…', icons.Smartphone],
    ['phone_screen_tap', 'Tapping on your screen…', icons.MousePointerClick],
    ['phone_screen_type', 'Typing on your screen…', icons.Keyboard],
    ['phone_screen_swipe', 'Swiping your screen…', icons.Move],
    ['phone_screen_action', 'Navigating your phone…', icons.Smartphone],
  ])('maps %s to a friendly label and icon', (name, label, icon) => {
    expect(toolActivityPresentation(name)).toEqual({ label, icon });
  });

  it.each([
    ['app_list', {}, 'Checking which apps are open…', icons.AppWindow],
    ['app_view', { app: 'TextEdit' }, 'Looking at TextEdit…', icons.AppWindow],
    ['app_click', { app: 'Safari', element: 4 }, 'Clicking in Safari…', icons.MousePointerClick],
    ['app_type', { app: 'Notes', text: 'hi' }, 'Typing in Notes…', icons.Keyboard],
    ['app_key', {}, 'Pressing keys in an app…', icons.Keyboard],
    ['app_scroll', { app: 'Safari' }, 'Scrolling in Safari…', icons.Mouse],
    ['app_drag', { app: 'Preview' }, 'Dragging in Preview…', icons.Move],
    ['app_set_value', { app: 'Mail' }, 'Filling in a field in Mail…', icons.TextCursorInput],
  ])('names the app %s works in', (name, args, label, icon) => {
    expect(toolActivityPresentation(name, args)).toEqual({ label, icon });
  });

  it.each([
    ['share_text', { text: 'On my way', app: 'whatsapp' }, 'Opening WhatsApp…', icons.Share2],
    ['share_text', { text: 'On my way', app: 'telegram' }, 'Opening Telegram…', icons.Share2],
    ['share_text', { text: 'On my way', app: 'any' }, 'Sharing a message…', icons.Share2],
    ['media_play', { query: 'Hard Fork', kind: 'podcast' }, 'Playing a podcast…', icons.Podcast],
    ['media_play', { query: 'Blue in Green', kind: 'song' }, 'Playing music…', icons.Music],
  ])('names what the phone tool %s opens', (name, args, label, icon) => {
    expect(toolActivityPresentation(name, args)).toEqual({ label, icon });
  });

  it('uses generic work presentation for unknown tools', () => {
    expect(toolActivityPresentation('custom_tool')).toEqual({ label: 'Working…', icon: icons.Wrench });
  });

  it('labels the agent\'s pulpo files commands like the web does', () => {
    expect(toolActivityPresentation('bash', { command: 'pulpo files cat "Projects/Plan.md"' })).toEqual({ icon: icons.FileText, label: 'Reading Plan.md…' })
    expect(toolActivityPresentation('bash', { command: 'cd /workspace && pulpo files push --to Notes notes.md' })).toEqual({ icon: icons.FolderUp, label: 'Saving to Files…' })
    expect(toolActivityPresentation('bash', { command: 'pulpo files rm Old/' })).toEqual({ icon: icons.Trash2, label: 'Moving Old to the trash…' })
    // Anything besides `pulpo files` keeps the bash label.
    expect(toolActivityPresentation('bash', { command: 'pulpo files ls && rm -rf /tmp/x' }).label).toBe('Running bash…')
    expect(toolActivityPresentation('bash', { command: 'ls -la' }).label).toBe('Running bash…')
  });
});
