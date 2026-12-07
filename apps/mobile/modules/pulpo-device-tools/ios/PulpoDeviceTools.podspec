Pod::Spec.new do |s|
  s.name             = 'PulpoDeviceTools'
  s.version          = '1.0.0'
  s.summary          = 'Play Store and App Store compliant on-device tools for Pulpo.'
  s.description      = 'Calendar, Reminders, Contacts, Location, Clipboard, Device Status, and safe URL actions for Pulpo.'
  s.author           = 'Pulpo'
  s.homepage         = 'https://github.com/IsaacThoman/pulpo'
  s.platforms        = { :ios => '18.0' }
  s.source           = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'EventKit', 'Contacts', 'ContactsUI', 'CoreLocation', 'AVFoundation', 'UIKit'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '*.swift'
end
