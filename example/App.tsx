import {StatusBar} from 'expo-status-bar';
import {useEffect, useRef, useState} from 'react';
import {
  AccessibilityInfo, Clipboard, Linking, Platform, ScrollView, Settings, StyleSheet, Text, View,
} from 'react-native';
import {
  detectLanguage, getDownloadedModel, getModelState, loadModel, release, toSrt, toText, transcribe, TinyASRError,
  useSpeechRecognition, type ErrorReason, type ModelState, type Recording, type Word,
} from 'rn-tinyasr';
import {bundledExtras, bundledModels, bundledSample, copyToCache, pickAudio, readSamples, save} from './files';
import {benchmark, type Report} from './benchmark';
import {downloadtest, selftest} from './selftest';
import {Models} from './Models';
import {Button, Progress, Row} from './ui';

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
  stopped: 'Finished', silence: 'Ended after the last word', interrupted: 'Ended by a call or another app', background: 'Ended when the app was closed',
  overrun: 'Ended: this phone could not keep up',
};
const countOf = (words: Word[]) => words.filter(w => w.text.trim()).length;

type Work = 'file' | 'model' | 'benchmark';
type Timing = {audio: number; seconds: number};

export default function App() {
  const [screen, setScreen] = useState<'speech' | 'models'>('speech');
  const [language, setLanguage] = useState('uk');
  const [work, setWork] = useState<Work>();
  const [status, setStatus] = useState('Ready');
  const [failed, setFailed] = useState(false);
  const [model, setModel] = useState<ModelState>(getModelState);
  const [progress, setProgress] = useState<number>();
  const [final, setFinal] = useState<Word[]>([]);
  const [showsLive, setShowsLive] = useState(false);
  const [timing, setTiming] = useState<Timing>();
  const [report, setReport] = useState<Report>();
  const controller = useRef<AbortController>(undefined);
  const [live, setLive] = useState<Parameters<typeof useSpeechRecognition>[0]>(null);
  const speech = useSpeechRecognition(live);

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
      setWork(undefined);
      setProgress(undefined);
      setModel(getModelState());
    }
  }
  const copy = (text: string) => { Clipboard.setString(text); say('Copied'); };
  const clear = () => { setFinal([]); setShowsLive(false); setTiming(undefined); setReport(undefined); };

  // The bundled model knows Ukrainian; the others are downloaded on the other screen.
  const files = async () => {
    // `auto` chooses among the languages of the bundled model: English, Russian and Ukrainian.
    const downloaded = language === 'auto' ? null : await getDownloadedModel(language);
    if (!downloaded && language !== 'uk' && language !== 'auto') throw Error('Download this language first.');
    return downloaded ?? bundledModels();
  };
  useEffect(() => {
    let current = true;
    const prepare = async () => ({...await files(), ...await bundledExtras(), language, autoStop: true});
    prepare().then(options => { if (current) setLive(options); }, () => { if (current) setLive(null); });
    return () => { current = false; };
  }, [language]);
  const {status: listening, error, reason, words: spoken} = speech;
  useEffect(() => {
    if (listening === 'starting') say('Starting…');
    else if (listening === 'listening') say('Listening…');
    else if (error) say(messages[error.reason] ?? error.message, true);
    else if (reason) say(`${endings[reason]}: ${countOf(spoken)} words`);
    setModel(getModelState());
  }, [listening, error, reason]);

  const recognize = (getFile: () => Promise<{pcm: string} | {audio: string} | undefined>) => attempt('file', 'Opening…', async signal => {
    const [model, {paragraphs, detector}, file] = [await files(), await bundledExtras(), await getFile()];
    if (!file) return 'No file chosen';
    clear();
    say('Transcribing…');
    let audio = 0;
    const start = performance.now();
    const run = (from: typeof file) => transcribe({
      ...model, ...from, paragraphs, detector, language, signal,
      onWords: words => setFinal(all => [...all, ...words]),
      onLanguage: found => say(`Transcribing, language: ${found.language}…`),
      onProgress: (share, duration) => { audio = duration; setProgress(share); },
    });
    const words = await run(file).catch(async e => {
      if (e.reason === 'E_PCM' && 'audio' in file && file.audio.startsWith('content:')) return run(await copyToCache(file.audio));
      throw e;
    });
    setFinal(words);
    setTiming({audio, seconds: (performance.now() - start) / 1000});
    return words.length ? `${countOf(words)} words` : 'No speech was found';
  });
  const detect = () => attempt('file', 'Opening…', async signal => {
    const [{vad}, {detector}, file] = [await bundledModels(), await bundledExtras(), await pickAudio()];
    if (!file) return 'No file chosen';
    clear();
    say('Detecting the language…');
    const run = (from: typeof file) => detectLanguage({...from, detector, vad, signal});
    const found = await run(file).catch(async e => {
      if (e.reason === 'E_PCM' && file.audio.startsWith('content:')) return run(await copyToCache(file.audio));
      throw e;
    });
    return found ? `Language: ${found.language}, ${Math.round(found.probability * 100)} % sure` : 'No speech was found';
  });
  const listen = () => { clear(); setShowsLive(true); speech.start(); };
  const load = () => attempt('model', 'Loading the model…', async signal => {
    const start = performance.now();
    await loadModel({...await files(), signal});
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

  const verify = (name: string, test: typeof selftest) => attempt('benchmark', 'Testing…', async () => {
    clear();
    const sample = await bundledSample();
    let result: string[] | string;
    try {
      result = await test({...await bundledModels(), ...await bundledExtras(), pcm: sample.path, samples: await readSamples(sample.path), language: 'uk'});
    } catch (e) { result = String((e as Error).message); }
    save(`${name}.json`, JSON.stringify(result));
    if (typeof result === 'string') throw Error(result);
    return `Passed: ${result.join(', ')}`;
  });

  // Lets a script start the work without a touch. Names: sample, selftest, downloadtest, benchmark/500.
  // None opens the microphone: only a touch does.
  // iOS: launch the app with the arguments -run benchmark/500. Android: open tinyasr://benchmark/500.
  const start = useRef((_: string) => {});
  start.current = command => {
    const [name, count] = command.split('/');
    if (name === 'sample') recognize(async () => ({pcm: (await bundledSample()).path}));
    if (name === 'selftest') verify(name, selftest);
    if (name === 'downloadtest') verify(name, downloadtest); // needs a network
    if (name === 'benchmark') measure(Number(count ?? 30));
  };
  useEffect(() => {
    if (Platform.OS === 'ios') start.current(String(Settings.get('run') ?? ''));
    else Linking.getInitialURL().then(url => start.current(url?.replace('tinyasr://', '') ?? ''));
  }, []);

  const busy = work !== undefined || listening !== 'idle';
  const shown = showsLive ? speech.words : final, draft = showsLive ? speech.draft : '';
  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
        <Text accessibilityRole="header" style={styles.title}>TinyASR</Text>
        <Row>
          <Button title="Speech" onPress={() => setScreen('speech')} disabled={screen === 'speech'} />
          <Button title="Models" onPress={() => setScreen('models')} disabled={screen === 'models' || busy} />
        </Row>
        {screen === 'models' && <Models language={language} onUse={code => { setLanguage(code); setScreen('speech'); }} />}
        {screen === 'speech' && <>
          <Text style={styles.note}>Language: {language}, recognized on this device. Model: {work === 'model' ? '…' : model}</Text>

          {listening === 'listening'
            ? <Button title="Stop" big onPress={speech.stop} />
            : <Button title="Listen" big onPress={listen} disabled={busy} />}
          <Row>
            <Button title="Choose a file" onPress={() => recognize(pickAudio)} disabled={busy} />
            <Button title="Sample" onPress={() => recognize(async () => ({pcm: (await bundledSample()).path}))} disabled={busy} />
            <Button title="Which language?" onPress={detect} disabled={busy} />
            <Button title={language === 'auto' ? 'Ukrainian only' : 'Any language'} disabled={busy}
              onPress={() => setLanguage(language === 'auto' ? 'uk' : 'auto')} />
          </Row>

          <View style={styles.status}>
            <Text testID="status" style={[styles.statusText, failed && styles.failed]}>{status}</Text>
            {busy && work !== 'model' && <Button title="Cancel" plain onPress={() => { controller.current?.abort(); speech.cancel(); }} />}
          </View>
          {progress !== undefined && <Progress share={progress} />}

          {(shown.length > 0 || draft !== '') && (
            <View style={styles.result}>
              <Text testID="text" selectable style={styles.text}>
                {toText(shown)}<Text style={styles.partial}>{shown.length && draft ? ' ' : ''}{draft}</Text>
              </Text>
              {!busy && <Row>
                <Button title="Copy" plain onPress={() => copy(toText(shown))} />
                <Button title="Copy as subtitles" plain onPress={() => copy(toSrt(shown))} />
              </Row>}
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
        </>}
      </ScrollView>
    </View>
  );
}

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
const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#fff'},
  content: {paddingHorizontal: 20, paddingTop: Platform.OS === 'ios' ? 16 : 72, paddingBottom: 48, gap: 16},
  title: {fontSize: 32, fontWeight: '700', color: '#111'},
  note: {fontSize: 15, lineHeight: 21, color: '#555'},
  status: {minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12},
  statusText: {flex: 1, fontSize: 16, lineHeight: 22, color: '#333'},
  failed: {color: '#b42318'},
  result: {gap: 4},
  text: {fontSize: 19, lineHeight: 28, color: '#111'},
  partial: {color: '#6b7280'},
  facts: {borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#c9d0da'},
  fact: {flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#c9d0da'},
  factName: {fontSize: 15, color: '#555'},
  factValue: {fontSize: 15, color: '#111', fontVariant: ['tabular-nums']},
});
