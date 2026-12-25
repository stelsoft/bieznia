import { useKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { BleState } from 'react-native-ble-manager';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { loadWorkouts } from './src/storage';
import * as store from './src/store';
import { useStore, type Role } from './src/store';
import type { Workout } from './src/training';

const decimal = (value: number, digits = 1) => value.toFixed(digits).replace('.', ',');
const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minutes = `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${minutes}` : minutes;
};

const BLUETOOTH: Partial<Record<BleState, string>> = {
  [BleState.Off]: 'Bluetooth jest wyłączony. Włącz go w Ustawieniach.',
  [BleState.Unauthorized]: 'Aplikacja nie ma zgody na Bluetooth. Nadaj ją w Ustawieniach > Bieżnia.',
  [BleState.Unsupported]: 'To urządzenie nie obsługuje Bluetooth LE.',
};

export default function App() {
  useKeepAwake();
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const s = useStore();
  const [picking, setPicking] = useState<Role | null>(null);
  const [history, setHistory] = useState<Workout[] | null>(null);
  const connected = s.links.treadmill === 'on';
  const moving = s.speed > 0;
  const mainAction = moving ? 'Pauza' : s.paused ? 'Wznów' : 'Start';
  const message = BLUETOOTH[s.bluetooth] ?? s.message;

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.row}>
        <Device role="treadmill" label="Bieżnia" onPress={setPicking} />
        <Device role="band" label="Opaska" onPress={setPicking} />
        <Tile style={styles.chip} label="Historia treningów" onPress={() => setHistory(loadWorkouts())}>
          <Text style={styles.chipText}>Historia</Text>
        </Tile>
      </View>

      {message && (
        <Tile style={styles.message} label={`${message} Dotknij, aby zamknąć`} onPress={store.dismissMessage}>
          <Text accessibilityLiveRegion="assertive" style={styles.messageText}>{message}</Text>
        </Tile>
      )}

      <View style={[styles.row, styles.stats]}>
        <Stat label="Czas" value={clock(s.workout?.duration ?? 0)} />
        <Stat label="Km" value={decimal((s.workout?.distance ?? 0) / 1000, 2)} />
        <Stat label="Kalorie" value={String(s.workout?.kcal ?? 0)} />
        <Stat label="Tętno" value={s.hr === null ? '--' : String(s.hr)} color={colors.heart} />
      </View>

      <Adjust
        label="Prędkość" unit="km/h" value={decimal(s.wanted ?? s.speed)}
        note={s.wanted === null ? undefined : `teraz ${decimal(s.speed)} km/h`}
        disabled={!connected || !moving} onChange={store.changeSpeed}
      />
      <Adjust
        label="Cel tętna" unit="ud./min" value={String(s.targetHr)} color={colors.heart}
        onChange={store.changeTargetHr}
      />
      <Adjust
        label="Limit AUTO" unit="km/h" value={decimal(s.limit)} color={colors.auto}
        onChange={store.changeLimit}
      />

      <Tile
        style={[styles.action, s.auto && { backgroundColor: colors.auto }]}
        label="Prędkość automatyczna z tętna" selected={s.auto}
        disabled={!s.auto && (!connected || s.hr === null)} onPress={store.toggleAuto}
      >
        <Text style={[styles.actionText, s.auto && { color: colors.background }]}>
          {s.auto ? `AUTO: utrzymuję ${s.targetHr}` : 'AUTO wyłączone'}
        </Text>
        {!s.auto && s.hr === null && <Text style={styles.label}>Wymaga tętna z opaski</Text>}
      </Tile>

      <View style={styles.row}>
        <Tile
          style={[styles.action, styles.main, { backgroundColor: moving ? colors.auto : colors.start }]}
          label={mainAction} disabled={!connected} onPress={moving ? store.pause : store.start}
        >
          <Text style={styles.mainText}>{mainAction.toUpperCase()}</Text>
        </Tile>
        <Tile
          style={[styles.action, styles.main, { backgroundColor: colors.stop }]} label="Stop"
          disabled={!connected} onPress={store.stop}
        >
          <Text style={styles.mainText}>STOP</Text>
        </Tile>
      </View>

      {picking && <Picker role={picking} onClose={() => setPicking(null)} />}
      {history && <History workouts={history} onClose={() => setHistory(null)} />}
    </SafeAreaView>
  );
}

function Tile({ label, selected, disabled, style, onPress, children }: {
  label: string;
  selected?: boolean;
  disabled?: boolean;
  style?: React.ComponentProps<typeof View>['style'];
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.tile, style, pressed && styles.pressed, disabled && styles.disabled]}
    >
      {children}
    </Pressable>
  );
}

function Device({ role, label, onPress }: { role: Role; label: string; onPress: (role: Role) => void }) {
  const { links, hr } = useStore();
  const link = links[role];
  const noPulse = role === 'band' && link === 'on' && hr === null;
  const status = noPulse ? 'brak tętna' : { off: 'połącz', connecting: 'łączę…', on: 'połączono' }[link];
  return (
    <Tile style={styles.chip} label={`${label}: ${status}`} onPress={() => onPress(role)}>
      <Text style={styles.chipText}>{label}</Text>
      <Text style={[styles.label, link === 'on' && { color: noPulse ? colors.auto : colors.start }]}>{status}</Text>
    </Tile>
  );
}

function Stat({ label, value, color = colors.text }: { label: string; value: string; color?: string }) {
  // Two rows of large numbers, or one row on short screens such as iPhone SE.
  const tall = useWindowDimensions().height >= 800;
  return (
    <View style={[styles.tile, styles.stat, tall && styles.statTall]} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{label}</Text>
      <Text style={[styles.statValue, tall && styles.statValueTall, { color }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
    </View>
  );
}

function Adjust({ label, unit, value, note, color = colors.text, disabled, onChange }: {
  label: string;
  unit: string;
  value: string;
  note?: string;
  color?: string;
  disabled?: boolean;
  onChange: (direction: 1 | -1) => void;
}) {
  return (
    <View style={[styles.row, styles.adjust]}>
      <Tile style={styles.step} label={`${label}: mniej`} disabled={disabled} onPress={() => onChange(-1)}>
        <Text style={styles.stepText}>−</Text>
      </Tile>
      <View style={[styles.tile, styles.value]} accessible accessibilityLabel={`${label}: ${value} ${unit}`}>
        <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{note ?? `${label}, ${unit}`}</Text>
        <Text style={[styles.valueText, { color }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      </View>
      <Tile style={styles.step} label={`${label}: więcej`} disabled={disabled} onPress={() => onChange(1)}>
        <Text style={styles.stepText}>+</Text>
      </Tile>
    </View>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.screen, styles.sheet]}>
        <Text style={styles.title} accessibilityRole="header">{title}</Text>
        <View style={styles.fill}>{children}</View>
        <Tile style={styles.action} label="Zamknij" onPress={onClose}>
          <Text style={styles.actionText}>Zamknij</Text>
        </Tile>
      </View>
    </Modal>
  );
}

function Picker({ role, onClose }: { role: Role; onClose: () => void }) {
  const { found, devices, bluetooth } = useStore();
  const saved = devices[role];
  const matches = (p: (typeof found)[number]) => !!p.advertising.serviceUUIDs?.includes(store.SERVICES[role]);
  const sorted = [...found].sort((a, b) => Number(matches(b)) - Number(matches(a)));
  const close = () => {
    store.stopScan();
    onClose();
  };
  return (
    <Sheet title={role === 'treadmill' ? 'Wybierz bieżnię' : 'Wybierz opaskę'} onClose={close}>
      <Text style={styles.hint}>
        {role === 'treadmill'
          ? 'Włącz bieżnię i zamknij inne aplikacje, które są z nią połączone.'
          : 'Xiaomi: w opasce włącz Ustawienia > udostępnianie tętna (Share HR). Polar: załóż czujnik, a w zegarku włącz „Share HR” przed startem treningu.'}
      </Text>
      {saved && (
        <Tile style={styles.item} label={`Rozłącz ${saved.name}`} onPress={() => store.forget(role)}>
          <Text style={styles.itemText}>{saved.name}</Text>
          <Text style={[styles.label, { color: colors.heart }]}>Rozłącz i zapomnij</Text>
        </Tile>
      )}
      <Tile style={styles.item} label="Szukaj urządzeń" disabled={bluetooth !== BleState.On} onPress={store.scan}>
        <Text style={styles.itemText}>Szukaj urządzeń</Text>
      </Tile>
      <FlatList
        data={sorted} keyExtractor={(p) => p.id}
        renderItem={({ item }) => {
          const name = item.name ?? item.advertising.localName ?? item.id;
          return (
            <Tile
              style={styles.item} label={name}
              onPress={() => {
                store.choose(role, { id: item.id, name });
                close();
              }}
            >
              <Text style={styles.itemText}>{name}</Text>
              {matches(item) && <Text style={[styles.label, { color: colors.start }]}>Pasuje</Text>}
            </Tile>
          );
        }}
      />
    </Sheet>
  );
}

function History({ workouts, onClose }: { workouts: Workout[]; onClose: () => void }) {
  return (
    <Sheet title="Historia treningów" onClose={onClose}>
      <FlatList
        data={workouts} keyExtractor={(w) => String(w.startedAt)}
        ListEmptyComponent={<Text style={styles.hint}>Tu pojawią się treningi zapisane z bieżni.</Text>}
        renderItem={({ item: w }) => (
          <View style={[styles.tile, styles.item]}>
            <Text style={styles.itemText}>
              {new Date(w.startedAt).toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' })}
            </Text>
            <Text style={styles.hint}>
              {`${clock(w.duration)} · ${decimal(w.distance / 1000, 2)} km · ${w.kcal} kcal`}
              {w.hrCount > 0 && ` · tętno śr. ${Math.round(w.hrSum / w.hrCount)}, maks. ${w.hrMax}`}
            </Text>
          </View>
        )}
      />
    </Sheet>
  );
}

// PostScript names of the fonts embedded by expo-font in app.json. Oxanium digits share one width.
const fonts = { medium: 'Oxanium-Medium', bold: 'Oxanium-Bold', extraBold: 'Oxanium-ExtraBold' };

const colors = {
  background: '#0b0f1a',
  tile: '#1a2233',
  text: '#ffffff',
  muted: '#a9b4c8',
  heart: '#ff7a85',
  auto: '#ffc53d',
  start: '#3ddc84',
  stop: '#ff5a5f',
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, padding: 10, gap: 10 },
  sheet: { padding: 20 },
  fill: { flex: 1, gap: 10 },
  row: { flexDirection: 'row', gap: 10 },
  tile: { backgroundColor: colors.tile, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.35 },
  chip: { flex: 1, minHeight: 52, padding: 6 },
  chipText: { color: colors.text, fontSize: 17, fontFamily: fonts.bold },
  label: { color: colors.muted, fontSize: 15, fontFamily: fonts.medium },
  message: { backgroundColor: colors.auto, padding: 12 },
  messageText: { color: colors.background, fontSize: 16, fontFamily: fonts.bold },
  stats: { flexWrap: 'wrap' },
  stat: { flexGrow: 1, flexBasis: '20%', paddingVertical: 6, paddingHorizontal: 2 },
  statTall: { flexBasis: '40%' },
  statValue: { fontSize: 28, fontFamily: fonts.bold },
  statValueTall: { fontSize: 54, lineHeight: 56 },
  adjust: { flex: 1 },
  step: { flex: 1 },
  stepText: { color: colors.text, fontSize: 56, lineHeight: 62, fontFamily: fonts.medium },
  value: { flex: 1.3 },
  valueText: { fontSize: 52, lineHeight: 56, fontFamily: fonts.extraBold },
  action: { minHeight: 64, padding: 8 },
  actionText: { color: colors.text, fontSize: 20, fontFamily: fonts.bold },
  main: { flex: 1, minHeight: 84 },
  mainText: { color: colors.background, fontSize: 30, fontFamily: fonts.extraBold },
  title: { color: colors.text, fontSize: 28, fontFamily: fonts.extraBold },
  hint: { color: colors.muted, fontSize: 16, fontFamily: fonts.medium },
  item: { minHeight: 64, padding: 12, marginBottom: 10 },
  itemText: { color: colors.text, fontSize: 18, fontFamily: fonts.bold },
});
