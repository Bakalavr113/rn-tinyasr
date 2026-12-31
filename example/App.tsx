import {StatusBar} from 'expo-status-bar';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {
  AccessibilityInfo, Clipboard, Linking, Platform, Pressable, ScrollView, Settings, StyleSheet, Text, View,
} from 'react-native';
import {
  getModelState, loadModel, release, startListening, transcribe, TinyASRError,
  type ErrorReason, type ModelState, type Recorder, type Recording, type Word,
} from 'rn-tinyasr';
import {bundledModels, bundledSample, copyToCache, pickAudio, readSamples, save} from './files';
import {benchmark, type Report} from './benchmark';
import {selftest} from './selftest';

const messages: Partial<Record<ErrorReason, string>> = {
  E_BUSY: 'Recognition is already running.',
  E_MODEL: 'The model could not be loaded.',
  E_PCM: 'This file has no audio that can be read. Try WAV, M4A or MP3.',
  E_READ: 'The file could not be read to its end.',
  E_PERMISSION: 'Allow the microphone for this app in Settings.',
  E_MICROPHONE: 'The microphone is not available. Another app or a call may be using it.',
  E_OUTPUT_LIMIT: 'The recording is too long. Split it into parts of about an hour.',
};
const endings: Record<Recording['reason'], string> = {
  stopped: 'Finished', interrupted: 'Ended by a call or another app', background: 'Ended when the app was closed',
  overrun: 'Ended: this phone could not keep up',
};
const joinWords = (words: Word[]) =>
  words.reduce((text, w) => text + (text && !w.join ? ' ' : '') + w.text, '');

type Work = 'file' | 'live' | 'model' | 'benchmark';
type Timing = {audio: number; seconds: number};

export default function App() {
  const [work, setWork] = useState<Work>();
  const [status, setStatus] = useState('Ready');
  const [failed, setFailed] = useState(false);
  const [model, setModel] = useState<ModelState>(getModelState);
  const [progress, setProgress] = useState<number>();
  const [final, setFinal] = useState('');
  const [partial, setPartial] = useState('');
  const [timing, setTiming] = useState<Timing>();
  const [report, setReport] = useState<Report>();
  const controller = useRef<AbortController>(undefined);
  const recorder = useRef<Recorder>(undefined);

  const say = (text: string, isFailure = false) => {
    setStatus(text);
    setFailed(isFailure);
    AccessibilityInfo.announceForAccessibility(text);
  };
  async function attempt(kind: Work, label: string, task: (signal: AbortSignal) => Promise<string>) {
    const abort = controller.current = new AbortController();
    setWork(kind);
    say(label);
    try {
      say(await task(abort.signal));
    } catch (e) {
      const reason = e instanceof TinyASRError ? e.reason : undefined;
      if (reason === 'E_CANCELLED') say('Cancelled');
      else say((reason && messages[reason]) ?? String((e as Error).message), true);
    } finally {
      recorder.current = undefined;
      setWork(undefined);
      setProgress(undefined);
      setPartial('');
      setModel(getModelState());
    }
  }
  const clear = () => { setFinal(''); setPartial(''); setTiming(undefined); setReport(undefined); };

  const recognize = (getFile: () => Promise<{pcm: string} | {audio: string} | undefined>) => attempt('file', 'Opening…', async signal => {
    const [files, file] = [await bundledModels(), await getFile()];
    if (!file) return 'No file chosen';
    clear();
    say('Transcribing…');
    let audio = 0;
    const start = performance.now();
    const run = (from: typeof file) => transcribe({
      ...files, ...from, language: 'uk', signal,
      onProgress: (share, duration) => { audio = duration; setProgress(share); },
    });
    const words = await run(file).catch(async e => {
      if (e.reason === 'E_PCM' && 'audio' in file && file.audio.startsWith('content:')) return run(await copyToCache(file.audio));
      throw e;
    });
    setFinal(joinWords(words));
    setTiming({audio, seconds: (performance.now() - start) / 1000});
    return words.length ? `${words.length} words` : 'No speech was found';
  });
  const listen = () => attempt('live', 'Starting…', async signal => {
    clear();
    const all: Word[] = [];
    recorder.current = await startListening({
      ...await bundledModels(), language: 'uk', signal,
      onPartial: words => setPartial(joinWords(words)),
      onFinal: words => { all.push(...words); setFinal(joinWords(all)); },
    });
    setModel(getModelState());
    say('Listening…');
    const {words, reason} = await recorder.current.done;
    return `${endings[reason]}: ${words.length} words`;
  });
  const load = () => attempt('model', 'Loading the model…', async signal => {
    const start = performance.now();
    await loadModel({...await bundledModels(), signal});
    return `Model loaded in ${(performance.now() - start).toFixed(0)} ms`;
  });
  const free = () => attempt('model', 'Releasing…', async () => { await release(); return 'Model released'; });
  const measure = (runs: number) => attempt('benchmark', 'Measuring…', async signal => {
    clear();
    const sample = await bundledSample();
    const result = await benchmark({
      ...await bundledModels(), pcm: sample.path, seconds: sample.seconds, samples: await readSamples(sample.path),
      language: 'uk', runs, signal, onRun: n => setProgress(n / runs),
    });
    setReport(result);
    save('benchmark.json', JSON.stringify(result, null, 1));
    return 'Benchmark finished';
  });

  const verify = () => attempt('benchmark', 'Testing…', async () => {
    clear();
    const sample = await bundledSample();
    let result: string[] | string;
    try {
      result = await selftest({...await bundledModels(), pcm: sample.path, samples: await readSamples(sample.path), language: 'uk'});
    } catch (e) { result = String((e as Error).message); }
    save('selftest.json', JSON.stringify(result));
    if (typeof result === 'string') throw Error(result);
    return `Passed: ${result.join(', ')}`;
  });

  // Lets a script start the work without a touch. Names: sample, selftest, benchmark/500.
  // None opens the microphone: only a touch does.
  // iOS: launch the app with the arguments -run benchmark/500. Android: open tinyasr://benchmark/500.
  const start = useRef((_: string) => {});
  start.current = command => {
    const [name, count] = command.split('/');
    if (name === 'sample') recognize(async () => ({pcm: (await bundledSample()).path}));
    if (name === 'selftest') verify();
    if (name === 'benchmark') measure(Number(count ?? 30));
  };
  useEffect(() => {
    if (Platform.OS === 'ios') start.current(String(Settings.get('run') ?? ''));
    else Linking.getInitialURL().then(url => start.current(url?.replace('tinyasr://', '') ?? ''));
  }, []);

  const busy = work !== undefined;
  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
        <Text accessibilityRole="header" style={styles.title}>TinyASR</Text>
        <Text style={styles.note}>Ukrainian, on this device, without a network. Model: {work === 'model' ? '…' : model}</Text>

        {work === 'live'
          ? <Button title="Stop" big onPress={() => recorder.current?.stop().catch(() => {})} />
          : <Button title="Listen" big onPress={listen} disabled={busy} />}
        <Row>
          <Button title="Choose a file" onPress={() => recognize(pickAudio)} disabled={busy} />
          <Button title="Sample" onPress={() => recognize(async () => ({pcm: (await bundledSample()).path}))} disabled={busy} />
        </Row>

        <View style={styles.status}>
          <Text testID="status" style={[styles.statusText, failed && styles.failed]}>{status}</Text>
          {busy && work !== 'model' && <Button title="Cancel" plain onPress={() => controller.current?.abort()} />}
        </View>
        {progress !== undefined && (
          <View accessibilityRole="progressbar" accessibilityValue={{min: 0, max: 100, now: Math.round(progress * 100)}} style={styles.track}>
            <View style={[styles.bar, {width: `${progress * 100}%`}]} />
          </View>
        )}

        {(final !== '' || partial !== '') && (
          <View style={styles.result}>
            <Text testID="text" selectable style={styles.text}>
              {final}<Text style={styles.partial}>{final && partial ? ' ' : ''}{partial}</Text>
            </Text>
            {!busy && <Button title="Copy" plain onPress={() => { Clipboard.setString(final); say('Copied'); }} />}
          </View>
        )}
        {timing && (
          <Facts of={[['Audio', `${timing.audio.toFixed(1)} s`], ['Recognition', `${timing.seconds.toFixed(2)} s`],
            ['Real-time factor', (timing.seconds / timing.audio).toFixed(3)]]} />
        )}
        {report && <Facts of={Object.entries(report).map(([name, value]) => [name, String(value)])} />}

        <Row>
          {model === 'ready'
            ? <Button title="Release model" onPress={free} disabled={busy} />
            : <Button title="Load model" onPress={load} disabled={busy} />}
          <Button title="Benchmark" onPress={() => measure(30)} disabled={busy} />
        </Row>
      </ScrollView>
    </View>
  );
}

const Row = ({children}: {children: ReactNode}) => <View style={styles.row}>{children}</View>;
const Facts = ({of}: {of: [string, string][]}) => (
  <View style={styles.facts}>
    {of.map(([name, value]) => (
      <View key={name} accessible style={styles.fact}>
        <Text style={styles.factName}>{name}</Text>
        <Text testID={name} style={styles.factValue}>{value}</Text>
      </View>
    ))}
  </View>
);
function Button({title, onPress, disabled = false, big = false, plain = false}:
  {title: string; onPress: () => void; disabled?: boolean; big?: boolean; plain?: boolean}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress} hitSlop={plain ? 8 : 0}
      style={({pressed}) => [plain ? styles.plain : [styles.button, big ? styles.big : styles.half],
        (pressed || disabled) && styles.dim]}>
      <Text style={big ? styles.bigText : styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#fff'},
  content: {paddingHorizontal: 20, paddingTop: Platform.OS === 'ios' ? 16 : 72, paddingBottom: 48, gap: 16},
  title: {fontSize: 32, fontWeight: '700', color: '#111'},
  note: {fontSize: 15, lineHeight: 21, color: '#555'},
  row: {flexDirection: 'row', gap: 12},
  button: {minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12},
  half: {flex: 1, backgroundColor: '#eef2f7'},
  big: {minHeight: 56, backgroundColor: '#1d4ed8'},
  plain: {minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start'},
  dim: {opacity: 0.45},
  buttonText: {color: '#1d4ed8', fontSize: 16, fontWeight: '600'},
  bigText: {color: '#fff', fontSize: 18, fontWeight: '600'},
  status: {minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12},
  statusText: {flex: 1, fontSize: 16, lineHeight: 22, color: '#333'},
  failed: {color: '#b42318'},
  track: {height: 4, borderRadius: 2, backgroundColor: '#e3e8ef', overflow: 'hidden'},
  bar: {height: 4, backgroundColor: '#1d4ed8'},
  result: {gap: 4},
  text: {fontSize: 19, lineHeight: 28, color: '#111'},
  partial: {color: '#6b7280'},
  facts: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#c9d0da'},
  fact: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#c9d0da'},
  factName: {fontSize: 15, color: '#555'},
  factValue: {fontSize: 15, color: '#111', fontVariant: ['tabular-nums']},
});
