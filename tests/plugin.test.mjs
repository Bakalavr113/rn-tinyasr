import {test} from 'node:test';
import assert from 'node:assert/strict';
import Module, {createRequire} from 'node:module';

// Stands in for Expo, which only apps have: a mod changes the file it is given at once.
const mod = key => (config, change) => ({...config, [key]: change({modResults: config[key]}).modResults});
const expo = {
  withInfoPlist: mod('plist'),
  withGradleProperties: mod('gradle'),
  AndroidConfig: {Permissions: {withPermissions: (config, names) => ({...config, permissions: names})}},
};
// A linked library finds Expo only from the folder of the app, where its commands run.
const {_load: load, _resolveFilename: resolve} = Module;
Module._load = (name, ...rest) => name === '/app/expo' ? expo : load(name, ...rest);
Module._resolveFilename = (name, parent, isMain, options) => {
  if (name !== 'expo/config-plugins') return resolve(name, parent, isMain, options);
  if (options?.paths?.includes(process.cwd())) return '/app/expo';
  throw Error('Cannot find Expo from here');
};
const plugin = createRequire(import.meta.url)('../app.plugin.js');
const archs = value => ({type: 'property', key: 'reactNativeArchitectures', value});
const app = (...gradle) => ({plist: {CFBundleName: 'App'}, gradle});

test('builds only for what the engine has', () => {
  const comment = {type: 'comment', value: 'x'};
  for (const [before, after] of [[[], 'arm64-v8a,x86_64'], [[archs('armeabi-v7a,arm64-v8a,x86,x86_64')], 'arm64-v8a,x86_64'],
    [[archs('arm64-v8a')], 'arm64-v8a'], [[archs(' x86_64 , x86')], 'x86_64'], [[archs('x86')], 'arm64-v8a,x86_64']])
    assert.deepEqual(plugin(app(comment, ...before)).gradle, [comment, archs(after)]);
});
test('asks for the microphone only with a text', () => {
  const without = plugin(app());
  assert.deepEqual([without.plist, without.permissions], [{CFBundleName: 'App'}, undefined]);
  const config = plugin(app(), {microphone: 'To write down what you say.'});
  assert.equal(config.plist.NSMicrophoneUsageDescription, 'To write down what you say.');
  assert.deepEqual(config.permissions, ['android.permission.RECORD_AUDIO']);
  for (const microphone of ['', ' ', true, null]) assert.throws(() => plugin(app(), {microphone}), /rn-tinyasr: "microphone"/);
});
