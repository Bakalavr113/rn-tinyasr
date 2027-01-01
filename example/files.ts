import {Asset} from 'expo-asset';
import {File, Paths} from 'expo-file-system';
import model from './models/en-ru-uk.tzf';
import vad from './models/silero_vad.onnx';
import detector from './models/tinylid.bin';
import paragraphs from './models/tinypar.tpar';
import sample from './models/sample.pcm';

// The engine reads plain files, so bundled assets are first copied to the cache folder.
async function localFile(asset: number) {
  const {localUri} = await Asset.fromModule(asset).downloadAsync();
  if (!localUri) throw Error('The asset has no local file');
  return new File(localUri);
}
export async function bundledModels() {
  const [m, v] = await Promise.all([localFile(model), localFile(vad)]);
  return {model: m.uri, vad: v.uri};
}
/** As downloadExtra() returns them, without the VAD. */
export async function bundledExtras() {
  const [d, p] = await Promise.all([localFile(detector), localFile(paragraphs)]);
  return {detector: d.uri, paragraphs: p.uri};
}
export async function bundledSample() {
  const file = await localFile(sample);
  return {path: file.uri, seconds: file.size / 32000};
}
export async function readSamples(path: string) {
  const bytes = await new File(path).bytes();
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
}
export async function pickAudio(): Promise<{audio: string} | undefined> {
  const picked = await File.pickFileAsync({mimeTypes: ['audio/*']});
  // A file:// URI on iOS, content:// on Android: transcribe() takes both.
  return picked.canceled ? undefined : {audio: picked.result.uri};
}
/** For a content:// URI whose provider only streams the file. */
export async function copyToCache(uri: string): Promise<{audio: string}> {
  const copy = new File(Paths.cache, 'picked-audio');
  if (copy.exists) copy.delete();
  copy.create();
  await copy.write(await new File(uri).bytes());
  return {audio: copy.uri};
}
/** For scripts to read afterwards. Contains numbers only, never words. */
export function save(name: string, text: string) {
  const file = new File(Paths.document, name);
  if (!file.exists) file.create();
  file.writeSync(text);
}
