import {Asset} from 'expo-asset';
import {File} from 'expo-file-system';
import {StatusBar} from 'expo-status-bar';
import {useRef, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {release, transcribe, type Word} from 'react-native-tinyasr';
import model from './models/en-ru-uk.tzf';
import vad from './models/silero_vad.onnx';
import sample from './models/sample.pcm';

type Run = {id: number; cold: boolean; seconds: number; audio: number};

// The engine reads plain files, so bundled assets are first copied to the cache folder.
async function localFile(asset: number) {
  const {localUri} = await Asset.fromModule(asset).downloadAsync();
  if (!localUri) throw Error('The asset has no local file');
  return {path: decodeURIComponent(localUri.replace('file://', '')), size: new File(localUri).size};
}
const joinWords = (words: Word[]) =>
  words.reduce((text, w) => text + (text && !w.join ? ' ' : '') + w.text, '');

export default function App() {
  const [status, setStatus] = useState('Ready');
  const [working, setWorking] = useState(false);
  const [text, setText] = useState('');
  const [runs, setRuns] = useState<Run[]>([]);
  const loaded = useRef(false);

  async function attempt(label: string, task: () => Promise<string>) {
    setWorking(true);
    setStatus(label);
    try {
      setStatus(await task());
    } catch (e) {
      const {code, message} = e as {code?: string; message: string};
      setStatus(`Failed: ${code ? `${code} ` : ''}${message}`);
    } finally {
      setWorking(false);
    }
  }
  const run = () => attempt('Transcribing…', async () => {
    const [m, v, pcm] = await Promise.all([model, vad, sample].map(localFile));
    const cold = !loaded.current;
    const start = performance.now();
    const words = await transcribe({model: m.path, vad: v.path, language: 'uk', pcm: pcm.path});
    const seconds = (performance.now() - start) / 1000;
    loaded.current = true;
    setText(joinWords(words));
    setRuns(all => [{id: all.length + 1, cold, seconds, audio: pcm.size / 32000}, ...all]);
    return `Done: ${words.length} words`;
  });
  const free = () => attempt('Releasing…', async () => {
    await release();
    loaded.current = false;
    return 'Model released';
  });

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <Text style={styles.title}>TinyASR</Text>
      <Text testID="status" accessibilityLiveRegion="polite" style={styles.status}>{status}</Text>
      <View style={styles.buttons}>
        <Button title="Transcribe" onPress={run} disabled={working} />
        <Button title="Release model" onPress={free} disabled={working} />
      </View>
      <ScrollView contentContainerStyle={styles.results}>
        {text !== '' && <Text testID="text" selectable style={styles.text}>{text}</Text>}
        {runs.map(r => (
          <Text key={r.id} style={styles.run}>
            {`#${r.id} ${r.cold ? 'with model load' : 'model in memory'}: ${r.seconds.toFixed(2)} s for ${r.audio.toFixed(1)} s of audio`}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

function Button({title, onPress, disabled}: {title: string; onPress: () => void; disabled: boolean}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress}
      style={({pressed}) => [styles.button, (pressed || disabled) && styles.dim]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#fff', paddingTop: 72, paddingHorizontal: 20, gap: 12},
  title: {fontSize: 28, fontWeight: '700', color: '#111'},
  status: {fontSize: 16, color: '#444'},
  buttons: {flexDirection: 'row', gap: 12},
  button: {flex: 1, minHeight: 48, borderRadius: 10, backgroundColor: '#1d4ed8', alignItems: 'center', justifyContent: 'center'},
  dim: {opacity: 0.5},
  buttonText: {color: '#fff', fontSize: 16, fontWeight: '600'},
  results: {gap: 8, paddingBottom: 40},
  text: {fontSize: 18, lineHeight: 26, color: '#111'},
  run: {fontSize: 14, color: '#444', fontVariant: ['tabular-nums']},
});
