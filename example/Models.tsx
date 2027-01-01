import {useCallback, useEffect, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {deleteModel, downloadModel, getDownloadedModel, TinyASRError, type ErrorReason} from 'rn-tinyasr';
import {Button, Progress} from './ui';

// A few of getSupportedLanguages(). French and German share one file: download or delete one, and the other follows.
const languages = {uk: 'Ukrainian', fr: 'French', de: 'German', es: 'Spanish', pl: 'Polish', ja: 'Japanese'};
const messages: Partial<Record<ErrorReason, string>> = {
  E_NETWORK: 'No connection to the server. Try again.',
  E_CHECKSUM: 'The server sent a wrong file.',
  E_STORAGE: 'Not enough free space.',
  E_BUSY: 'Wait until the recognition ends.',
};
type Download = {share: number; total: number; controller: AbortController};

/** Downloads, cancels and deletes models. `onUse` gets the language to recognize. */
export function Models({language, onUse}: {language: string; onUse: (language: string) => void}) {
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState<Record<string, Download>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const shown = useRef(true);

  const refresh = useCallback(async () => {
    const found = await Promise.all(Object.keys(languages).map(async code => [code, (await getDownloadedModel(code)) !== null]));
    if (shown.current) setReady(Object.fromEntries(found));
  }, []);
  useEffect(() => {
    shown.current = true;
    refresh();
    return () => { shown.current = false; };
  }, [refresh]);
  // Leaving the screen stops what it started.
  const running = useRef(active);
  running.current = active;
  useEffect(() => () => { for (const {controller} of Object.values(running.current)) controller.abort(); }, []);

  async function attempt(code: string, work: () => Promise<unknown>) {
    setFailed(({[code]: _, ...others}) => others);
    try { await work(); } catch (e) {
      const reason = e instanceof TinyASRError ? e.reason : 'E_UNKNOWN';
      if (reason !== 'E_CANCELLED') setFailed(all => ({...all, [code]: messages[reason] ?? String((e as Error).message)}));
    }
    setActive(({[code]: _, ...others}) => others);
    await refresh();
  }
  const download = (code: string) => attempt(code, () => {
    const controller = new AbortController();
    const show = (share: number, total: number) => setActive(all => ({...all, [code]: {share, total, controller}}));
    show(0, 0);
    return downloadModel(code, show, {signal: controller.signal});
  });

  return (
    <View>
      {Object.entries(languages).map(([code, name]) => {
        const now = active[code];
        const state = now ? `${Math.round(now.share * 100)} %${now.total ? ` of ${(now.total / 1e6).toFixed(0)} MB` : ''}`
          : failed[code] ?? (language === code ? 'In use' : ready[code] ? 'On this device' : 'Not downloaded');
        return (
          <View key={code} style={styles.model}>
            <View style={styles.line}>
              <View style={styles.names}>
                <Text style={styles.name}>{name}</Text>
                <Text testID={`model-${code}`} style={[styles.state, failed[code] && !now ? styles.failed : undefined]}>{state}</Text>
              </View>
              {now ? <Button title="Cancel" label={`Cancel ${name}`} plain onPress={() => now.controller.abort()} />
                : ready[code] ? <>
                  {language !== code && <Button title="Use" label={`Use ${name}`} plain onPress={() => onUse(code)} />}
                  <Button title="Delete" label={`Delete ${name}`} plain onPress={() => attempt(code, () => deleteModel(code))} />
                </>
                : <Button title="Download" label={`Download ${name}`} plain onPress={() => download(code)} />}
            </View>
            {now && <Progress share={now.share} />}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  model: {paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#c9d0da'},
  line: {flexDirection: 'row', alignItems: 'center', gap: 20},
  names: {flex: 1},
  name: {fontSize: 17, color: '#111'},
  state: {fontSize: 15, lineHeight: 21, color: '#555', fontVariant: ['tabular-nums']},
  failed: {color: '#b42318'},
});
