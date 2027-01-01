Pod::Spec.new do |s|
  s.name           = 'SongReader'
  s.version        = '1.0.0'
  s.summary        = 'Loudness of songs over time'
  s.author         = 'Stelsoft'
  s.homepage       = 'https://github.com/stelsoft/bieznia'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
