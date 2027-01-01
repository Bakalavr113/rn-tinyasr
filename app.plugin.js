// The Expo config plugin: in app.json
//   "plugins": [["rn-tinyasr", {"microphone": "Your speech is recognized on this device."}]]
// Without "microphone" the app asks for no permission.
// A linked copy of this library, as in example/, finds Expo only from the folder of the app.
const expo = require.resolve('expo/config-plugins', {paths: [__dirname, process.cwd()]});
const {AndroidConfig, withGradleProperties, withInfoPlist} = require(expo);

const ENGINE = ['arm64-v8a', 'x86_64']; // as in vendor/android
const KEY = 'reactNativeArchitectures';

module.exports = function withTinyASR(config, {microphone} = {}) {
  if (microphone !== undefined) {
    if (typeof microphone !== 'string' || !microphone.trim())
      throw Error('rn-tinyasr: "microphone" must be the text that iOS shows when it asks for the microphone');
    config = AndroidConfig.Permissions.withPermissions(config, ['android.permission.RECORD_AUDIO']);
    config = withInfoPlist(config, ios => {
      ios.modResults.NSMicrophoneUsageDescription = microphone;
      return ios;
    });
  }
  return withGradleProperties(config, android => {
    const line = android.modResults.find(({type, key}) => type === 'property' && key === KEY);
    const wanted = line ? line.value.split(',').map(name => name.trim()) : ENGINE;
    const value = wanted.filter(name => ENGINE.includes(name)).join(',') || ENGINE.join(',');
    if (line) line.value = value; else android.modResults.push({type: 'property', key: KEY, value});
    return android;
  });
};
