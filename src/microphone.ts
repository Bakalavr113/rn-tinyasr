import {PermissionsAndroid, Platform} from 'react-native';

// Android asks for the microphone through JavaScript; iOS does it in ios/Microphone.mm.
export async function mayRecord(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const {RECORD_AUDIO} = PermissionsAndroid.PERMISSIONS;
  return (await PermissionsAndroid.request(RECORD_AUDIO)) === PermissionsAndroid.RESULTS.GRANTED;
}
