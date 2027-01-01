const path = require('path');
const {getDefaultConfig} = require('expo/metro-config');

const library = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);
// The library is linked from the parent folder and uses this app's copy of React Native.
config.watchFolders = [path.join(library, 'src')];
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
config.resolver.extraNodeModules = {'rn-tinyasr': library};
config.resolver.assetExts.push('tzf', 'onnx', 'bin', 'tpar', 'pcm');
module.exports = config;
