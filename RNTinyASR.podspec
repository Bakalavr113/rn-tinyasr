Pod::Spec.new do |s|
  s.name = 'RNTinyASR'
  s.version = '0.0.1-alpha.0'
  s.summary = 'On-device transcription of audio files'
  s.homepage = 'https://github.com/dkaraush/tinyasr'
  s.author = 'RNTinyASR contributors'
  s.license = 'UNLICENSED'
  s.source = { :git => 'https://github.com/Bakalavr113/react-native-tinyasr.git', :tag => s.version.to_s }
  s.platform = :ios, '15.6'
  s.source_files = 'ios/*.{h,mm}', 'cpp/*.hpp', 'vendor/include/*.h'
  s.vendored_frameworks = 'vendor/TinyASR.xcframework'
  s.pod_target_xcconfig = { 'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/vendor/include" "$(PODS_TARGET_SRCROOT)/cpp"' }
  install_modules_dependencies(s)
end
