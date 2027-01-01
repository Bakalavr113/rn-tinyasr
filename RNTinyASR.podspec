require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

# The engine is built for simulators on Apple silicon only. Both the pod and the app must know: with x86_64 in either,
# CocoaPods finds no matching library or the app does not link.
only_arm64 = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }

Pod::Spec.new do |s|
  s.name = 'RNTinyASR'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = package['homepage']
  s.author = package['author']
  s.license = package['license']
  s.source = { :git => 'https://github.com/Bakalavr113/rn-tinyasr.git', :tag => "v#{s.version}" }
  s.platform = :ios, '15.6'
  s.frameworks = 'AudioToolbox', 'AVFoundation', 'UIKit'
  s.libraries = 'z'
  s.source_files = 'ios/*.{h,hpp,mm}', 'cpp/*.hpp', 'vendor/include/*.h'
  # C++: an umbrella header with these would not compile.
  s.private_header_files = 'ios/*.{h,hpp}', 'cpp/*.hpp', 'vendor/include/*.h'
  s.vendored_frameworks = 'vendor/TinyASR.xcframework'
  s.pod_target_xcconfig = {
    'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/vendor/include" "$(PODS_TARGET_SRCROOT)/cpp"',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
  }.merge(only_arm64)
  s.user_target_xcconfig = only_arm64
  install_modules_dependencies(s)
end
