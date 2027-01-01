import {type ReactNode} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';

export const Row = ({children}: {children: ReactNode}) => <View style={styles.row}>{children}</View>;
export function Button({title, label = title, onPress, disabled = false, big = false, plain = false}:
  {title: string; /** For a screen reader, if the title alone is unclear. */ label?: string; onPress: () => void;
    disabled?: boolean; big?: boolean; plain?: boolean}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled}
      onPress={onPress} hitSlop={plain ? 8 : 0}
      style={({pressed}) => [plain ? styles.plain : [styles.button, big ? styles.big : styles.half],
        (pressed || disabled) && styles.dim]}>
      <Text style={big ? styles.bigText : styles.buttonText}>{title}</Text>
    </Pressable>
  );
}
export const Progress = ({share}: {share: number}) => (
  <View accessibilityRole="progressbar" accessibilityValue={{min: 0, max: 100, now: Math.round(share * 100)}} style={styles.track}>
    <View style={[styles.bar, {width: `${share * 100}%`}]} />
  </View>
);

const styles = StyleSheet.create({
  row: {flexDirection: 'row', gap: 12},
  button: {minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12},
  half: {flex: 1, backgroundColor: '#eef2f7'},
  big: {minHeight: 56, backgroundColor: '#1d4ed8'},
  plain: {minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start'},
  dim: {opacity: 0.45},
  buttonText: {color: '#1d4ed8', fontSize: 16, fontWeight: '600'},
  bigText: {color: '#fff', fontSize: 18, fontWeight: '600'},
  track: {height: 4, borderRadius: 2, backgroundColor: '#e3e8ef', overflow: 'hidden'},
  bar: {height: 4, backgroundColor: '#1d4ed8'},
});
