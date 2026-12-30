import {Asset} from 'expo-asset';
import {File, Paths} from 'expo-file-system';
import model from './models/en-ru-uk.tzf';
import vad from './models/silero_vad.onnx';
import sample from './models/sample.pcm';

const toPath = (uri: string) => decodeURIComponent(uri.replace('file://', ''));

// The engine reads plain files, so bundled assets are first copied to the cache folder.
async function localFile(asset: number) {
  const {localUri} = await Asset.fromModule(asset).downloadAsync();
  if (!localUri) throw Error('The asset has no local file');
  return new File(localUri);
}
export async function bundledModels() {
  const [m, v] = await Promise.all([localFile(model), localFile(vad)]);
  return {model: toPath(m.uri), vad: toPath(v.uri)};
}
export async function bundledSample() {
  const file = await localFile(sample);
  return {path: toPath(file.uri), seconds: file.size / 32000};
}
export async function readSamples(path: string) {
  const bytes = await new File('file://' + encodeURI(path)).bytes();
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
}
export async function pickAudio(): Promise<{audio: string} | undefined> {
  const picked = await File.pickFileAsync({mimeTypes: ['audio/*']});
  if (picked.canceled) return undefined;
  const file = picked.result;
  if (file.uri.startsWith('file://')) return {audio: toPath(file.uri)};
  // Android gives a content:// address, which only Android's own classes can open.
  const copy = new File(Paths.cache, 'picked-audio');
  if (copy.exists) copy.delete();
  copy.create();
  await copy.write(await file.bytes());
  return {audio: toPath(copy.uri)};
}
/** For scripts to read afterwards. Contains numbers only, never words. */
export function save(name: string, text: string) {
  const file = new File(Paths.document, name);
  if (!file.exists) file.create();
  file.writeSync(text);
}
