import {TurboModuleRegistry, type TurboModule} from 'react-native';

export interface Spec extends TurboModule {
  transcribe(model: string, vad: string, language: string, pcm: string): Promise<string>;
  unload(): Promise<boolean>;
}
export default TurboModuleRegistry.getEnforcing<Spec>('TinyASR');
