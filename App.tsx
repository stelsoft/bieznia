import * as Sentry from '@sentry/react-native';
import * as Brightness from 'expo-brightness';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import * as ScreenOrientation from 'expo-screen-orientation';
import { Accelerometer } from 'expo-sensors';
import { StatusBar } from 'expo-status-bar';
import * as Updates from 'expo-updates';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, AppState, FlatList, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, useWindowDimensions, View,
  type GestureResponderEvent,
} from 'react-native';
import { BleState } from 'react-native-ble-manager';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { canReadSongs } from './src/music';
import { loadWorkouts } from './src/storage';
import {
  agoText, averageHr, averageSpeed, calories, clock, decimal, GOALS, goalText, hour, leftText, planName, planText, resultsText, short, songText, stageText, targetText,
} from './src/format';
import * as store from './src/store';
import { useStore, type Role } from './src/store';
import { isUpsideDown } from './src/tilt';
import { listOf, videoOf } from './src/youtube';
import { VideoPlayer } from './src/VideoPlayer';
import {
  FIRST_LENGTHS, FIRST_STAGE, GOAL_KINDS, movedGoal, progress, stageResults, WARNING,
  GOAL_STEPS, type Goal, type HourGoal, type Plan, type Stage, type Workout,
} from './src/training';

const BLUETOOTH: Partial<Record<BleState, string>> = {
  [BleState.Off]: 'Bluetooth jest wyłączony. Włącz go w Ustawieniach.',
  [BleState.Unauthorized]: Platform.OS === 'android'
    ? 'Aplikacja nie ma zgody na wyszukiwanie urządzeń. Nadaj ją w Ustawieniach > Aplikacje > Bieżnia > Uprawnienia.'
    : 'Aplikacja nie ma zgody na Bluetooth. Nadaj ją w Ustawieniach > Bieżnia.',
  [BleState.Unsupported]: 'To urządzenie nie obsługuje Bluetooth LE.',
};

/** The current touch lights up the dimmed screen. Only belt controls react to it as well. */
let wakingTouch = false;

/** Turns a full-screen view upside down with its padding: iPhones without a home button never do it by themselves. */
function useFlip(upright = false) {
  const { upsideDown } = useStore();
  const { width, height } = useWindowDimensions();
  const { top, bottom, left, right } = useSafeAreaInsets();
  return upsideDown && !upright && height >= width
    ? { flip: styles.flip, top: bottom, bottom: top, left: right, right: left }
    : { flip: null, top, bottom, left, right };
}

export default function App() {
  const { upsideDown } = useStore();
  useEffect(() => {
    store.begin();
  }, []);
  useEffect(() => {
    let turned = false;
    Accelerometer.setUpdateInterval(500);
    const listener = Accelerometer.addListener(({ x, y }) => {
      const before = turned;
      // iOS reports gravity with the opposite sign than Android.
      turned = isUpsideDown(turned, x, Platform.OS === 'ios' ? y : -y);
      // Twice in a row, so that a jolt does not turn the picture.
      if (turned === before) store.setUpsideDown(turned);
    });
    return () => listener.remove();
  }, []);
  // The system would leave the picture on its side after a turn through that position.
  useEffect(() => {
    if (!upsideDown) return;
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    return () => {
      ScreenOrientation.unlockAsync().catch(() => {});
    };
  }, [upsideDown]);
  return (
    <SafeAreaProvider>
      <StatusBar style="light" hidden={upsideDown} />
      <Main />
    </SafeAreaProvider>
  );
}

function Main() {
  const s = useStore();
  const [sheet, setSheet] = useState<Role | 'settings' | 'goal' | 'results' | null>(null);
  // Never over another sheet: iOS shows one at a time. A new workout closes it, or it would cover STOP.
  useEffect(() => {
    setSheet((open) => (s.finished ? open ?? 'results' : open === 'results' ? null : open));
  }, [s.finished]);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const { flip, top, bottom, left, right } = useFlip();
  const insets = { paddingTop: 10 + top, paddingBottom: 10 + bottom, paddingLeft: 10 + left, paddingRight: 10 + right };
  // Short screens such as iPhone SE.
  const low = !landscape && height < 700;
  const connected = s.links.treadmill === 'on';
  const moving = s.speed > 0;
  const running = moving || s.starting;
  const canSteer = connected && moving && !s.pending;
  const message = BLUETOOTH[s.bluetooth] ?? s.message;
  const now = s.workout && progress(s.workout, s.speed);
  const changing = !!now?.next && now.seconds <= WARNING;
  // From the countdown of the belt on, so that the player is ready for the first song.
  const plan = s.workout ? s.workout.plan : running ? s.plan : null;
  const video = !now?.done && !!plan?.stages.some(({ song }) => song && videoOf(song.file));
  // A goal can be set on a moving belt too. A training with stages has its own.
  const canAim = !now && !!s.workout && (moving || s.paused);
  const [aiming, setAiming] = useState<Goal['kind'] | null>(null);
  // Kept here, because a rotation mounts the popup again.
  const [aimBy, setAimBy] = useState<AimBy>('more');
  useEffect(() => {
    if (!canAim) setAiming(null);
  }, [canAim]);

  // The video would stop with the screen.
  const keepAwake = s.keepAwake || video;
  useEffect(() => {
    if (!keepAwake) return;
    activateKeepAwakeAsync().catch(() => {});
    return () => {
      deactivateKeepAwake().catch(() => {});
    };
  }, [keepAwake]);

  const [dimmed, setDimmed] = useState(false);
  const [touches, setTouches] = useState(0);
  const dimAfter = s.keepAwake && !sheet && !devicesOpen && !video ? s.dimAfter : 0;
  // Every touch, every new message, the goal reached and each change of a stage light the screen up again.
  useEffect(() => {
    setDimmed(false);
    if (!dimAfter) return;
    const timer = setTimeout(() => setDimmed(AppState.currentState === 'active'), dimAfter * 1000);
    return () => clearTimeout(timer);
  }, [dimAfter, touches, message, s.goalReached, changing]);
  // iOS changes the brightness of the whole phone, so other apps must get the previous one back.
  useEffect(() => {
    const listener = AppState.addEventListener('change', () => setTouches((n) => n + 1));
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (!dimmed) return;
    const dimming = Brightness.getBrightnessAsync().then(async (before) => {
      // The iPhone backlight is at its minimum by about 90%, an overlay does the rest.
      await Brightness.setBrightnessAsync(before * (1 - Math.min(90, s.dimLevel) / 100));
      return before;
    });
    return () => {
      dimming.then((before) => (Platform.OS === 'android'
        ? Brightness.restoreSystemBrightnessAsync()
        : Brightness.setBrightnessAsync(before))).catch(() => {});
    };
  }, [dimmed, s.dimLevel]);

  // The unfolded buttons would cover the message and the clock.
  useEffect(() => {
    if (message || running) setDevicesOpen(false);
  }, [message, running]);
  const messageTile = message && (
    <Tile style={styles.message} label={`${message} Dotknij, aby zamknąć`} onPress={store.dismissMessage}>
      <Text accessibilityLiveRegion="assertive" style={styles.messageText}>{message}</Text>
    </Tile>
  );
  const chosen = s.plan ? planName(s.plan) : s.goal && goalText(s.goal);
  // The hour keeps the fingers apart: a miss between pause and stop changes nothing.
  const mainButtons = (
    <>
      {running && (!s.slowPause || s.pending === 'pause') ? (
        <MainButton
          label="Pauza" color={colors.auto} busy={s.pending === 'pause'} disabled={!canSteer} onPress={store.pause}
        />
      ) : (
        <MainButton
          label={s.paused ? 'Wznów' : 'Start'} color={colors.start} busy={s.pending === 'start'}
          disabled={!connected || s.pending !== null} onPress={store.start}
        />
      )}
      <Hour
        style={[landscape ? styles.side : styles.hour, aiming && styles.behind]} reached={s.goalReached}
        goal={s.goal?.kind === 'hour' ? hour(s.goal.value) : undefined}
      />
      {/* STOP waits only for its own answer, never for the one to another button. */}
      {running || s.paused ? (
        <MainButton
          label="Stop" color={colors.stop} busy={s.pending === 'stop'}
          disabled={!connected || s.pending === 'stop'} onPress={store.stop}
        />
      ) : (
        <Tile
          style={styles.main} label={`Cel: ${chosen ?? 'brak'}`}
          disabled={s.pending !== null} onPress={() => setSheet('goal')}
        >
          <Text style={[styles.mainText, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit>CEL</Text>
          {chosen && <Text style={styles.goalNote} numberOfLines={1} adjustsFontSizeToFit>{chosen}</Text>}
        </Tile>
      )}
    </>
  );
  const smallStats = video ? low || landscape || !!message : low && !!message;
  const goalOf = (kind: Goal['kind']) => {
    const onPress = () => {
      setAimBy('more');
      setAiming(kind);
    };
    const aim = canAim ? { onPress } : undefined;
    if (s.goal?.kind !== kind) return aim;
    const { value, amount } = s.goal;
    return {
      ...aim, reached: s.goalReached, goal: amount === undefined ? GOALS[kind].text(value) : goalText({ kind, value: amount }),
      left: amount === undefined || s.goalReached ? undefined : { kind, value, amount },
    };
  };
  const time = (
    <Time
      key={s.workout?.startedAt} low={smallStats} duration={s.workout?.duration ?? 0} start={s.clockStart}
      {...goalOf('duration')}
    />
  );
  const distance = (
    <Stat
      label="Km" low={smallStats} value={decimal((s.workout?.distance ?? 0) / 1000, 2)} passed={s.workout?.distance} color={colors.distance}
      {...goalOf('distance')}
    />
  );
  const kcal = (
    <Stat
      label="Kalorie" low={smallStats} value={calories(s.workout?.kcal ?? 0)} passed={s.workout?.kcal} color={colors.kcal} {...goalOf('kcal')}
    />
  );
  const heart = <Stat label="Tętno" low={smallStats} value={s.hr === null ? '--' : String(s.hr)} color={colors.heart} />;
  const favorites = s.favorites.map((kmh, i) => {
    const active = moving && Math.abs((s.wanted ?? s.speed) - kmh) < 0.05;
    return (
      <Tile
        key={i} style={[styles.side, active && { backgroundColor: colors.text, borderColor: colors.text }]}
        label={`Prędkość ${short(kmh)} km/h`} always selected={active}
        disabled={!canSteer} onPress={() => store.setSpeed(kmh)}
      >
        <Text
          style={[styles.favoriteText, active && { color: colors.background }]} numberOfLines={1} adjustsFontSizeToFit
        >
          {short(kmh)}
        </Text>
      </Tile>
    );
  });
  const adjust = (
    <Adjust
      label="Prędkość" unit="km/h" value={decimal(s.wanted ?? s.speed)}
      note={s.wanted === null ? undefined : `teraz ${decimal(s.speed)} km/h`}
      reached={s.wanted === null || s.auto}
      disabled={!canSteer} onChange={store.changeSpeed}
    />
  );
  const auto = (
    <Tile
      style={[styles.chip, s.auto && { backgroundColor: colors.auto, borderColor: colors.auto }]}
      label="Prędkość automatyczna z tętna" selected={s.auto}
      disabled={!s.auto && (!connected || s.hr === null)} onPress={store.toggleAuto}
    >
      <Text style={[styles.chipText, s.auto && { color: colors.background }]}>AUTO</Text>
      <Text style={[styles.chipNote, s.auto && { color: colors.background }]} numberOfLines={1} adjustsFontSizeToFit>
        {s.auto ? `utrzymuję ${s.targetHr}` : s.hr === null ? 'wymaga tętna' : 'wyłączone'}
      </Text>
    </Tile>
  );
  // A stage has its own ones, shown in its panel.
  const limits = !now && (
    <Text style={styles.stripText} numberOfLines={1} adjustsFontSizeToFit>
      {`${landscape ? 'Cel' : 'AUTO: cel'} ${s.targetHr}, limit ${short(s.limit)}`}
    </Text>
  );
  const devices = (
    <Tile
      style={[styles.chip, devicesOpen && styles.raised]} label={devicesOpen ? 'Zamknij' : 'Urządzenia'}
      onTouchStart={keepOpen} onPress={() => setDevicesOpen(!devicesOpen)}
    >
      <Text style={styles.chipText} numberOfLines={1} adjustsFontSizeToFit>
        {devicesOpen ? 'Zamknij' : 'Urządzenia'}
      </Text>
    </Tile>
  );
  const settings = (
    <Tile style={styles.chip} label="Ustawienia" onPress={() => setSheet('settings')}>
      <Text style={styles.chipText} numberOfLines={1} adjustsFontSizeToFit>Ustawienia</Text>
    </Tile>
  );

  // Rows (columns on a phone on its side) of buttons and of measurements in turn, so that a miss rarely hits another button.
  return (
    <View
      style={[styles.screen, insets, flip]}
      onStartShouldSetResponderCapture={() => {
        wakingTouch = dimmed;
        setTouches((n) => n + 1);
        return false;
      }}
      // A touch next to the unfolded buttons folds them and still does its own job. Touches in the open sheets bubble up here too.
      onTouchStart={() => !sheet && setDevicesOpen(false)}
    >
      {/* New keys after a rotation: the native layout engine keeps stale sizes in views it has already measured. */}
      {landscape ? (
        <View key="landscape" style={styles.fill}>
          {messageTile}
          {now && <StagePanel low wide />}
          {/* From the right: the main buttons are under the right thumb. */}
          <View style={[styles.row, styles.side, styles.fromRight]}>
            <View style={[styles.fill, styles.overShade]}>
              <View style={styles.fill}>{mainButtons}</View>
              {!now && (
                <View style={[styles.tile, styles.strip, styles.menuLow, aiming && styles.behind]}><Status role="treadmill" label="Bieżnia" /></View>
              )}
            </View>
            {video && (
              <View style={[styles.fill, styles.wide]}>
                <View style={[styles.row, styles.side]}>{time}{distance}</View>
                <View style={[styles.row, styles.side]}>{kcal}{heart}</View>
              </View>
            )}
            {video && <VideoPlayer style={styles.videoWide} />}
            {!video && <View style={[styles.fill, styles.wide]}>
              {time}
              {distance}
              {!now && <View style={[styles.row, styles.menuLow]}>{auto}</View>}
            </View>}
            {!video && <View style={[styles.fill, styles.narrow]}>
              {favorites}
              {!now && (
                <View style={[styles.tile, styles.strip, styles.menuLow]}><Status role="band" label="Opaska" /></View>
              )}
            </View>}
            {!video && <View style={[styles.fill, styles.wide]}>
              {kcal}
              {heart}
              {!now && <View style={[styles.row, styles.menuLow]}>{devices}{settings}</View>}
              {!now && <DevicesMenu upwards open={devicesOpen} onPress={setSheet} />}
            </View>}
            <View style={styles.fill}>
              <View style={[styles.fill, styles.upwards]}>{adjust}</View>
              {!now && <View style={[styles.tile, styles.strip, styles.menuLow]}>{limits}</View>}
            </View>
            {aiming && <GoalPopup kind={aiming} by={aimBy} setBy={setAimBy} style={styles.popupWide} onClose={() => setAiming(null)} />}
          </View>
        </View>
      ) : (
        <View key="portrait" style={styles.fill}>
          {now ? <StagePanel low={low || video} /> : (
            <View style={[styles.row, low || video ? styles.menuLow : styles.menu]}>
              {auto}
              {devices}
              {settings}
            </View>
          )}
          {messageTile}
          {video && <VideoPlayer style={{ height: Math.max(200, ((width - insets.paddingLeft - insets.paddingRight) * 9) / 16) }} />}
          <View style={[styles.row, styles.side]}>
            {time}
            {distance}
            {video && low && kcal}
            {video && low && heart}
          </View>
          <View style={[styles.row, low || video ? styles.controlsLow : styles.controls]}>{adjust}</View>
          {!(video && low) && (
            <View style={[styles.row, styles.side]}>
              {kcal}
              {heart}
            </View>
          )}
          {/* The video takes their place, the music sets the speed then. */}
          {!video && <View style={[styles.row, low ? styles.controlsLow : styles.controls]}>{favorites}</View>}
          <View style={[styles.tile, styles.strip]}>
            <Status role="treadmill" label="Bieżnia" />
            <Status role="band" label="Opaska" />
            {limits}
          </View>
          {aiming && <GoalPopup kind={aiming} by={aimBy} setBy={setAimBy} style={low ? styles.popupLow : styles.popup} onClose={() => setAiming(null)} />}
          {/* At the bottom, where the thumb of either hand gets to. */}
          <View style={[styles.row, low || video ? styles.controlsLow : styles.mainRow]}>{mainButtons}</View>
          {!now && <DevicesMenu open={devicesOpen} low={low} onPress={setSheet} />}
        </View>
      )}

      {dimmed && s.dimLevel > 90 && <View style={[styles.dim, { opacity: 1 - (100 - s.dimLevel) / 10 }]} />}
      {(sheet === 'treadmill' || sheet === 'band') && <Picker role={sheet} onClose={() => setSheet(null)} />}
      {sheet === 'goal' && <GoalSheet onClose={() => setSheet(null)} />}
      {sheet === 'results' && s.finished && <Results workout={s.finished} onClose={() => setSheet(null)} />}
      {sheet === 'settings' && <Settings onClose={() => setSheet(null)} />}
    </View>
  );
}

/** In place of the menu during a training with stages. */
function StagePanel({ low, wide }: {
  low: boolean;
  /** On a phone on its side the button is over the clock, away from the other buttons. */
  wide?: boolean;
}) {
  const { workout, speed, pending, paused, auto, hr, waiting } = useStore();
  const now = progress(workout!, speed)!;
  const doing = waiting ? 'czekam na YouTube' : now.stage.by === 'speed' || speed === 0 ? undefined : !auto ? 'ręcznie' : hr === null ? 'brak tętna' : undefined;
  const { title, note } = stageText(workout!, speed, doing)!;
  const lit = useBlink(now.done);
  const ending = !!now.next && now.seconds <= WARNING;
  const dark = (lit || ending) && { color: colors.background };
  return (
    <View style={[styles.row, low ? styles.stageLow : styles.stage]}>
      <View
        style={[styles.tile, styles.stagePanel, wide && styles.stageWide, (lit || ending) && { backgroundColor: colors.auto }]} accessible
        accessibilityLabel={`${title}, ${note}`}
      >
        <Text style={[styles.stageTitle, low && styles.stageTitleLow, dark]} numberOfLines={1} adjustsFontSizeToFit>
          {title}
        </Text>
        <Text style={[styles.label, dark]} numberOfLines={1} adjustsFontSizeToFit>{note}</Text>
      </View>
      {now.next && (
        <Tile
          always style={wide ? styles.wide : styles.skip} label="Następny etap" disabled={speed === 0 || paused || pending !== null}
          onPress={store.skipStage}
        >
          <Text style={styles.chipText} numberOfLines={1} adjustsFontSizeToFit>DALEJ</Text>
        </Tile>
      )}
      {wide && (
        <View style={[styles.tile, styles.side, styles.statuses]}>
          <Status role="treadmill" label="Bieżnia" />
          <Status role="band" label="Opaska" />
        </View>
      )}
    </View>
  );
}

function MainButton({ label, color, busy, disabled, onPress }: {
  label: string;
  color: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Tile
      style={[styles.main, !busy && { backgroundColor: color, borderColor: color }]}
      label={label} always busy={busy} disabled={disabled} onPress={onPress}
    >
      {busy && <ActivityIndicator color={colors.text} />}
      <Text style={[styles.mainText, busy && { color: colors.muted }]} numberOfLines={1} adjustsFontSizeToFit>{label.toUpperCase()}</Text>
    </Tile>
  );
}

function Tile({ label, always, repeat, selected, busy, disabled, style, onTouchStart, onPress, children }: {
  label: string;
  /** Works on a dimmed screen too. */
  always?: boolean;
  /** Held down, it keeps pressing itself, faster and faster. */
  repeat?: boolean;
  selected?: boolean;
  busy?: boolean;
  disabled?: boolean;
  style?: React.ComponentProps<typeof View>['style'];
  onTouchStart?: (e: GestureResponderEvent) => void;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const release = () => clearTimeout(timer.current);
  useEffect(() => release, []);
  // The one from the latest render: each repeat starts from the value left by the previous one.
  const latest = useRef(onPress);
  useEffect(() => {
    latest.current = onPress;
  });
  const press = (delay: number) => {
    latest.current();
    timer.current = setTimeout(() => press(Math.max(60, delay - 20)), delay);
  };
  return (
    <Pressable
      onLongPress={repeat ? () => press(250) : undefined} onPressOut={release}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, busy, disabled }}
      disabled={disabled} onTouchStart={onTouchStart}
      onPress={() => {
        if (always || !wakingTouch) onPress();
        wakingTouch = false;
      }}
      style={({ pressed }) => [styles.tile, styles.button, style, pressed && styles.pressed, disabled && !busy && styles.disabled]}
    >
      {children}
    </Pressable>
  );
}

/** What to show about a device, also when a connected band sends no heart rate. */
function useLink(role: Role) {
  const { links, hr } = useStore();
  const link = links[role];
  const noPulse = role === 'band' && link === 'on' && hr === null;
  return {
    link,
    fine: link === 'on' && !noPulse,
    status: noPulse ? 'brak tętna' : { off: 'połącz', connecting: 'łączę…', on: 'połączono' }[link],
    color: noPulse ? colors.auto : link === 'on' ? colors.start : colors.muted,
  };
}

const keepOpen = (e: GestureResponderEvent) => e.stopPropagation();

/** Unfolds from the menu over the measurements. The main buttons stay free. */
function DevicesMenu({ open, low, upwards, onPress }: {
  open: boolean;
  low?: boolean;
  /** From a menu at the bottom, on a phone on its side. */
  upwards?: boolean;
  onPress: (role: Role) => void;
}) {
  const [shown, setShown] = useState(open);
  const [unfolded] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (open) setShown(true);
    const animation = open
      ? Animated.spring(unfolded, { toValue: 1, friction: 7, tension: 70, useNativeDriver: true })
      : Animated.timing(unfolded, { toValue: 0, duration: 160, useNativeDriver: true });
    animation.start(({ finished }) => {
      if (finished && !open) setShown(false);
    });
    return () => animation.stop();
  }, [open, unfolded]);
  if (!shown) return null;
  const place = upwards ? styles.devicesMenuUp : low ? styles.devicesMenuLow : styles.devicesMenuDown;
  const between = (from: number, to: number) => unfolded.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  return (
    <Animated.View
      onTouchStart={keepOpen}
      style={[styles.row, styles.devicesMenu, place, {
        opacity: unfolded.interpolate({ inputRange: [0, 0.3], outputRange: [0, 1], extrapolate: 'clamp' }),
        // Flat on purpose: iOS sorts 3D layers by depth, so a tilted one flickers through the tiles under it.
        transform: [{ scaleY: between(0, 1) }, { scaleX: between(0.35, 1) }],
      }]}
    >
      <Device role="treadmill" label="Bieżnia" onPress={onPress} />
      <Device role="band" label="Opaska" onPress={onPress} />
    </Animated.View>
  );
}

function Device({ role, label, onPress }: { role: Role; label: string; onPress: (role: Role) => void }) {
  const { link, status } = useLink(role);
  return (
    <Tile style={[styles.device, styles.raised]} label={`${label}: ${status}`} onPress={() => onPress(role)}>
      <Text style={styles.chipText}>{label}</Text>
      <View style={styles.busyRow}>
        {link === 'connecting' && <ActivityIndicator size="small" color={colors.text} />}
        <Text style={[styles.label, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit>{status}</Text>
      </View>
    </Tile>
  );
}

/** Not a button, only the state. */
function Status({ role, label }: { role: Role; label: string }) {
  const { link, fine, status, color } = useLink(role);
  return (
    <View style={styles.status}>
      <View style={[styles.statusDot, { backgroundColor: color }]} />
      <Text style={styles.stripText} numberOfLines={1} adjustsFontSizeToFit>
        {fine ? label : `${label}: ${link === 'off' ? 'brak' : status}`}
      </Text>
    </View>
  );
}

/** The treadmill counts whole seconds. In between, this clock runs by itself, but stops soon after the packets do. */
function Time({ duration, start, ...stat }: {
  duration: number;
  start: number | null;
} & Omit<React.ComponentProps<typeof Stat>, 'label' | 'value' | 'small' | 'passed' | 'color'>) {
  const [shown, setShown] = useState(duration);
  useEffect(() => {
    if (start === null) {
      setShown(duration);
      return;
    }
    const update = () => {
      // The Android service keeps timers running in the background, where nobody sees the clock.
      if (AppState.currentState !== 'active') return;
      setShown((was) => Math.max(was, Math.min((Date.now() - start) / 1000, duration + 1.999)));
    };
    const timer = setInterval(update, 47);
    return () => clearInterval(timer);
  }, [duration, start]);
  return (
    <Stat
      {...stat} label="Czas" value={clock(shown)} passed={shown} small={String(Math.floor((shown % 1) * 1000)).padStart(3, '0')}
    />
  );
}

/** When the current minute began. */
function useMinute() {
  const read = () => Math.floor(Date.now() / 60_000) * 60_000;
  const [minute, setMinute] = useState(read);
  useEffect(() => {
    const timer = setInterval(() => setMinute(read()), 1000);
    return () => clearInterval(timer);
  }, []);
  return minute;
}

/** The status bar with the hour is hidden on a phone that lies on its side or stands upside down. */
function Hour({ style, goal, reached }: {
  style: React.ComponentProps<typeof View>['style'];
  goal?: string;
  reached: boolean;
}) {
  const now = hour(useMinute());
  const lit = useBlink(!!goal && reached);
  const dark = lit && { color: colors.background };
  return (
    <View
      style={[styles.tile, style, lit && { backgroundColor: colors.text }]} accessible
      accessibilityLabel={`Godzina: ${now}${goal ? `, cel ${goal}${reached ? ' osiągnięty' : ''}` : ''}`}
    >
      <Text style={[styles.label, dark]} numberOfLines={1} adjustsFontSizeToFit>{goal ? `cel ${goal}` : 'Godzina'}</Text>
      <Text style={[styles.hourText, dark]} numberOfLines={1} adjustsFontSizeToFit>{now}</Text>
    </View>
  );
}

function useBlink(on = false) {
  const [lit, setLit] = useState(false);
  useEffect(() => {
    if (!on) return;
    setLit(true);
    const timer = setInterval(() => setLit((was) => !was), 500);
    return () => {
      clearInterval(timer);
      setLit(false);
    };
  }, [on]);
  return lit;
}

function Stat({ label, low, value, small, goal, reached, left, passed = 0, color = colors.text, onPress }: {
  label: string;
  low: boolean;
  value: string;
  /** Under the middle of the value. */
  small?: string;
  goal?: string;
  /** Blinks from now on. */
  reached?: boolean;
  /** A goal set during the workout: counted down from `passed` in place of the value. */
  left?: Required<Goal>;
  passed?: number;
  color?: string;
  onPress?: () => void;
}) {
  const lit = useBlink(reached);
  const dark = lit && { color: colors.background };
  const name = `${label}: ${value}${goal ? `, cel ${goal}${reached ? ' osiągnięty' : ''}` : ''}`;
  const look = [styles.stat, lit && { backgroundColor: color }];
  const target = onPress && !left && !reached && (
    <View style={[styles.target, { borderColor: color }]}>
      <View style={[styles.targetRing, { borderColor: color }]}><View style={[styles.targetDot, { backgroundColor: color }]} /></View>
    </View>
  );
  if (left) {
    const togo = Math.max(0, left.value - passed);
    const text = leftText(left.kind, togo);
    return (
      <Tile style={[styles.statButton, look]} label={`${name}, zostało ${text}`} onPress={onPress!}>
        <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>Zostało z {goal}</Text>
        <Text style={[styles.statValue, styles.statValueLeft, low && styles.statValueLow, { color }]} numberOfLines={1} adjustsFontSizeToFit>
          {text.split(' ')[0]}
        </Text>
        <View style={styles.goalBar}>
          <View style={[styles.goalBarDone, { width: `${Math.min(100, Math.max(0, 100 - (togo / left.amount) * 100))}%` }]} />
        </View>
        <Text style={styles.label} numberOfLines={1}>razem {value}</Text>
      </Tile>
    );
  }
  const content = (
    <>
      <Text style={[styles.label, dark]} numberOfLines={1} adjustsFontSizeToFit>{goal ? `${label} · cel ${goal}` : label}</Text>
      <View style={styles.statRow}>
        <Text style={[styles.statValue, low && styles.statValueLow, { color }, dark]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
        {small && <Text style={[styles.label, styles.statSmall, dark]}>{small}</Text>}
      </View>
      {target}
    </>
  );
  return onPress ? <Tile style={[styles.statButton, look]} label={`${name}. Ustaw cel`} onPress={onPress}>{content}</Tile>
    : <View style={[styles.tile, look]} accessible accessibilityLabel={name}>{content}</View>;
}

const MORE = { duration: [300, 600, 900, 1800], distance: [500, 1000, 2000, 5000], kcal: [25, 50, 100, 200] };
const TOTALS = {
  duration: [10, 15, 20, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300, 360].map((minutes) => minutes * 60),
  distance: [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 42].map((km) => km * 1000),
  kcal: [50, 100, 150, 200, 250, 300, 400, 500, 600, 800, 1000, 1500, 2000, 3000],
};
const TITLES = { duration: 'Cel: czas', distance: 'Cel: dystans', kcal: 'Cel: kalorie' };
const QUARTER = 900_000;
/** Counted from now, for the whole workout or to an hour of the day. */
type AimBy = 'more' | 'total' | 'hour';

/** A goal for a moving belt. Unlike a sheet it leaves the pause and STOP free: they are drawn over its shade. */
function GoalPopup({ kind, by, setBy, style, onClose }: {
  kind: Goal['kind'];
  by: AimBy;
  setBy: (by: AimBy) => void;
  /** Where there is room next to those buttons. */
  style: React.ComponentProps<typeof View>['style'];
  onClose: () => void;
}) {
  const { goal, goals, workout } = useStore();
  const minute = useMinute();
  const passed = workout?.[kind] ?? 0;
  // Not the one that comes within 2 minutes.
  const quarter = (Math.floor((minute + 120_000) / QUARTER) + 1) * QUARTER;
  const [end, setEnd] = useState(quarter);
  // A total that is already behind would be reached at once.
  const above = (value: number): Goal => (value > passed ? { kind, value } : movedGoal({ kind, value: passed - (passed % GOAL_STEPS[kind]) }, 1));
  const own: Goal | HourGoal = by === 'hour' ? { kind: 'hour', value: Math.max(end, minute + 60_000) }
    : by === 'total' ? above(goals[kind]) : { kind, value: goals[kind] };
  const quick: (Goal | HourGoal)[] = by === 'hour' ? [0, 1, 2, 3].map((i) => ({ kind: 'hour', value: quarter + i * QUARTER }))
    : (by === 'total' ? TOTALS[kind].filter((value) => value > passed).slice(0, 4) : MORE[kind]).map((value) => ({ kind, value }));
  const move = (direction: 1 | -1) => {
    if (own.kind === 'hour') setEnd(own.value + direction * 60_000);
    else store.changeGoal(by === 'total' ? above(movedGoal(own, direction).value) : movedGoal(own, direction));
  };
  const choose = (next: Goal | HourGoal) => {
    if (by === 'more') store.addGoal(kind, next.value);
    else store.setGoal(next);
    onClose();
  };
  const number = (next: Goal | HourGoal) => (next.kind === 'hour' ? hour(next.value) : GOALS[next.kind].text(next.value));
  const name = (next: Goal | HourGoal) => `Ustaw cel: ${{ more: 'jeszcze ', total: 'łącznie ', hour: '' }[by]}${goalText(next)}`;
  return (
    <>
      <Pressable
        style={styles.shade} accessible={false}
        onPress={() => {
          if (!wakingTouch) onClose();
          wakingTouch = false;
        }}
      />
      <View style={[styles.popupPlace, style]} pointerEvents="box-none" accessibilityViewIsModal>
        <View style={styles.goalPanel}>
          <View style={styles.header}>
            <Text style={[styles.itemText, styles.side]} numberOfLines={1} adjustsFontSizeToFit>{TITLES[kind]}</Text>
            {goal && (
              <Tile
                style={[styles.tool, styles.remove]} label="Usuń cel"
                onPress={() => {
                  store.setGoal(null);
                  onClose();
                }}
              >
                <Text style={[styles.chipText, styles.removeText]}>Usuń cel</Text>
              </Tile>
            )}
            <Tile style={styles.tool} label="Zamknij" onPress={onClose}><Text style={styles.toolText}>✕</Text></Tile>
          </View>
          <View style={styles.row}>
            {([['more', 'Jeszcze'], ['total', 'Łącznie'], ...(kind === 'duration' ? [['hour', 'Do godziny'] as const] : [])] as const).map(([id, text]) => (
              <Tile key={id} style={[styles.chip, styles.option, by === id && styles.optionOn]} selected={by === id} label={text} onPress={() => setBy(id)}>
                <Text style={[styles.label, by === id && { color: colors.background }]} numberOfLines={1} adjustsFontSizeToFit>{text}</Text>
              </Tile>
            ))}
          </View>
          <View style={[styles.row, styles.quickGoals]}>
            {quick.map((next) => (
              <Tile key={next.value} style={styles.chip} label={name(next)} onPress={() => choose(next)}>
                <Text
                  style={[styles.quickGoalText, by === 'hour' && styles.quickHourText, { color: GOAL_COLORS[kind] }]} numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {number(next)}
                </Text>
                {next.kind !== 'hour' && <Text style={styles.chipNote}>{GOALS[next.kind].unit}</Text>}
              </Tile>
            ))}
          </View>
          <View style={styles.row}>
            <Setting
              label="Inny" unit={kind !== 'duration' ? GOALS[kind].unit : by === 'more' ? `do ${hour(minute + own.value * 1000)}` : by === 'total' ? 'min' : 'godzina'}
              value={kind === 'duration' && by === 'more' ? goalText(own) : number(own)} color={GOAL_COLORS[kind]} onChange={move}
            />
            <Tile style={styles.pick} label={`${name(own)}, własny`} onPress={() => choose(own)}>
              <Text style={styles.chipText}>Ustaw</Text>
            </Tile>
          </View>
        </View>
      </View>
    </>
  );
}

function Adjust({ label, unit, value, note, reached, disabled, onChange }: {
  label: string;
  unit: string;
  value: string;
  note?: string;
  /** False until the belt gets to the speed shown. */
  reached: boolean;
  disabled?: boolean;
  onChange: (direction: 1 | -1) => void;
}) {
  return (
    <>
      <Tile always style={styles.side} label={`${label}: mniej`} disabled={disabled} onPress={() => onChange(-1)}>
        <Text style={styles.stepText}>−</Text>
      </Tile>
      <View style={[styles.tile, styles.value]} accessible accessibilityLabel={`${label}: ${value} ${unit}`}>
        <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{note ?? `${label}, ${unit}`}</Text>
        <Text style={[styles.valueText, !reached && { color: colors.muted }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      </View>
      <Tile always style={styles.side} label={`${label}: więcej`} disabled={disabled} onPress={() => onChange(1)}>
        <Text style={styles.stepText}>+</Text>
      </Tile>
    </>
  );
}

function Setting({ label, unit, value, wide, color = colors.text, onChange }: {
  label: string;
  unit: string;
  value: string;
  wide?: boolean;
  color?: string;
  onChange: (direction: 1 | -1) => void;
}) {
  return (
    <View style={[styles.tile, styles.setting, wide && styles.settingWide]}>
      <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{`${label}, ${unit}`}</Text>
      <View style={styles.settingRow}>
        <Tile repeat style={styles.settingStep} label={`${label}: mniej`} onPress={() => onChange(-1)}>
          <Text style={styles.settingStepText}>−</Text>
        </Tile>
        <Text
          style={[styles.settingValue, { color }]} numberOfLines={1} adjustsFontSizeToFit
          accessibilityLabel={`${label}: ${value} ${unit}`}
        >
          {value}
        </Text>
        <Tile repeat style={styles.settingStep} label={`${label}: więcej`} onPress={() => onChange(1)}>
          <Text style={styles.settingStepText}>+</Text>
        </Tile>
      </View>
    </View>
  );
}

function Sheet({ title, upright, action, onClose, children }: {
  title: string;
  /** The keyboard never turns upside down, so neither does a sheet with a text field in use. */
  upright?: boolean;
  action?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const { upsideDown } = useStore();
  const { flip, top, bottom, left, right } = useFlip(upright);
  const { width, height } = useWindowDimensions();
  const sides = { paddingLeft: 20 + left, paddingRight: 20 + right };
  // On Android the sheet covers the whole screen, also under the system bars.
  const bars = Platform.OS === 'android' ? { paddingTop: 20 + top, paddingBottom: 20 + bottom }
    // Upside down the title is next to the home indicator.
    : flip && { paddingTop: 20 + top };
  return (
    <Modal
      animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}
      supportedOrientations={upsideDown ? ['portrait'] : ['portrait', 'landscape']}
    >
      <View style={[styles.screen, styles.sheet, sides, bars, flip]}>
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">{title}</Text>
          {action}
        </View>
        <View key={String(width > height)} style={styles.fill}>{children}</View>
        <Tile style={styles.action} label="Zamknij" onPress={onClose}>
          <Text style={styles.actionText}>Zamknij</Text>
        </Tile>
      </View>
    </Modal>
  );
}

function Picker({ role, onClose }: { role: Role; onClose: () => void }) {
  const { found, devices, bluetooth, links, scanning } = useStore();
  const connecting = links[role] === 'connecting';
  const saved = devices[role];
  const matches = (p: (typeof found)[number]) => !!p.advertising.serviceUUIDs?.includes(store.SERVICES[role]);
  const sorted = [...found].sort((a, b) => Number(matches(b)) - Number(matches(a)));
  const close = () => {
    store.stopScan();
    onClose();
  };
  return (
    <Sheet title={role === 'treadmill' ? 'Wybierz bieżnię' : 'Opaska lub zegarek'} onClose={close}>
      <FlatList
        ListHeaderComponent={
          <>
            <Text style={styles.hint}>
              {role === 'treadmill'
                ? [
                  'Włącz bieżnię i zamknij inne aplikacje, które są z nią połączone.',
                  'Domyos: najpierw włącz FTMS w aplikacji Domyos E Connected (ikona Bluetooth, ustawienia sprzętu, „Aktywuj”), zamknij ją i wyłącz bieżnię na chwilę. Wystarczy raz.',
                ].join('\n\n')
                : [
                  'Garmin: przytrzymaj LIGHT i wybierz ikonę nadawania tętna (Broadcast Heart Rate), potem naciśnij START. Zostaw ten ekran włączony na cały trening.',
                  'Xiaomi: w opasce włącz Ustawienia > udostępnianie tętna (Share HR).',
                  'Polar: załóż czujnik, a w zegarku włącz „Share HR” przed startem treningu.',
                ].join('\n\n')}
            </Text>
            {saved && (
              <Tile style={styles.item} label={`Rozłącz ${saved.name}`} onPress={() => store.forget(role)}>
                <View style={styles.busyRow}>
                  {connecting && <ActivityIndicator color={colors.text} />}
                  <Text style={styles.itemText}>{connecting ? `Łączę: ${saved.name}` : saved.name}</Text>
                </View>
                <Text style={[styles.label, { color: colors.heart }]}>Rozłącz i zapomnij</Text>
              </Tile>
            )}
            <Tile
              style={styles.item} label="Szukaj urządzeń" busy={scanning}
              disabled={bluetooth !== BleState.On || scanning || connecting} onPress={store.scan}
            >
              <View style={styles.busyRow}>
                {scanning && <ActivityIndicator color={colors.text} />}
                <Text style={[styles.itemText, scanning && { color: colors.muted }]}>
                  {scanning ? 'Szukam urządzeń…' : 'Szukaj urządzeń'}
                </Text>
              </View>
            </Tile>
          </>
        }
        data={sorted} keyExtractor={(p) => p.id}
        renderItem={({ item }) => {
          const name = item.name ?? item.advertising.localName ?? item.id;
          return (
            <Tile
              style={styles.item} label={name} disabled={connecting}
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

/** A saved training or a value for this one workout. */
function GoalSheet({ onClose }: { onClose: () => void }) {
  const { goal, goals, plan, plans } = useStore();
  const music = store.planFromMusic();
  const minute = useMinute();
  // The length and the hour are one goal. Set only when the hour was changed last: then it stays, and the length gets shorter.
  const [end, setEnd] = useState<number | null>(null);
  const duration = end === null ? goals.duration : Math.max(60, (end - minute) / 1000);
  const until = minute + duration * 1000;
  const time: Goal | HourGoal = end === null ? { kind: 'duration', value: duration } : { kind: 'hour', value: until };
  const moveTime = (direction: 1 | -1, byHour: boolean) => {
    const next = movedGoal({ kind: 'duration', value: duration }, direction);
    store.changeGoal(next);
    setEnd(byHour ? minute + next.value * 1000 : null);
  };
  const choose = (next: Goal | HourGoal | null, nextPlan?: Plan) => {
    store.setGoal(next, nextPlan);
    onClose();
  };
  return (
    <Sheet title="Cel treningu" onClose={onClose}>
      <ScrollView contentContainerStyle={styles.settings}>
        {(goal || plan) && (
          <Tile style={[styles.actionLow, styles.remove]} label="Usuń cel" onPress={() => choose(null)}>
            <Text style={[styles.actionText, styles.removeText]}>Usuń cel</Text>
          </Tile>
        )}
        <Text style={styles.section} accessibilityRole="header">Tylko na ten raz</Text>
        <View style={styles.row}>
          <Setting
            label={GOALS.duration.label} unit={GOALS.duration.unit} value={GOALS.duration.text(duration)}
            onChange={(direction) => moveTime(direction, false)}
          />
          <Setting wide label="Koniec" unit="godzina" value={hour(until)} onChange={(direction) => moveTime(direction, true)} />
        </View>
        <Tile style={styles.actionLow} label={`Ustaw cel ${goalText(time)}`} onPress={() => choose(time)}>
          <Text style={styles.actionText}>Ustaw {goalText(time)}</Text>
        </Tile>
        {(['distance', 'kcal'] as const).map((kind) => {
          const own = { kind, value: goals[kind] };
          return (
            <View key={kind} style={styles.row}>
              <Setting
                label={GOALS[kind].label} unit={GOALS[kind].unit} value={GOALS[kind].text(own.value)}
                color={GOAL_COLORS[kind]}
                onChange={(direction) => store.changeGoal(movedGoal(own, direction))}
              />
              <Tile style={styles.pick} label={`Ustaw cel ${goalText(own)}`} onPress={() => choose(own)}>
                <Text style={styles.chipText}>Ustaw</Text>
              </Tile>
            </View>
          );
        })}
        <Text style={styles.section} accessibilityRole="header">Moje treningi</Text>
        {plans.map((item, i) => <PlanTile key={i} plan={item} onPress={() => choose(null, item)} />)}
        {music && <PlanTile plan={music} onPress={() => choose(null, music)} />}
        {!plans.length && !music && (
          <Text style={styles.hint}>Treningi z etapami{canReadSongs && ' i z muzyki'} dodasz w ustawieniach.</Text>
        )}
      </ScrollView>
    </Sheet>
  );
}

function PlanTile({ plan, onPress }: { plan: Plan; onPress: () => void }) {
  return (
    <Tile style={styles.plan} label={`${planName(plan)}, ${planText(plan)}`} onPress={onPress}>
      <Text style={styles.actionText} numberOfLines={1}>{planName(plan)}</Text>
      <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{planText(plan)}</Text>
    </Tile>
  );
}

/** Every change is saved at once, like the other settings. */
function PlanEditor({ index, onClose }: { index: number; onClose: () => void }) {
  const plan = useStore().plans[index];
  const [typing, setTyping] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { stages, rounds } = plan;
  const setStages = (next: Stage[]) => store.changePlan(index, { stages: next });
  const change = (i: number, patch: Partial<Stage>) =>
    setStages(stages.map((stage, j) => (j === i ? { ...stage, ...patch } : stage)));
  const swap = (i: number) => setStages([...stages.slice(0, i), stages[i + 1], stages[i], ...stages.slice(i + 2)]);
  return (
    <Sheet title="Trening" upright={typing} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.settings} keyboardShouldPersistTaps="handled">
        <TextInput
          style={[styles.input, styles.name]} accessibilityLabel="Nazwa treningu" placeholder="Nazwa treningu"
          placeholderTextColor={colors.muted} maxLength={30} value={plan.name} returnKeyType="done"
          onChangeText={(name) => store.changePlan(index, { name })}
          onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
        />
        <View style={styles.row}>
          <Setting
            label="Cała lista" unit="razy" value={String(rounds)}
            onChange={(direction) => store.changePlan(index, { rounds: Math.min(50, Math.max(1, rounds + direction)) })}
          />
        </View>
        <Text style={styles.label}>{planText(plan)}</Text>
        {stages.map((stage, i) => (
          <StageEditor
            key={i} number={i + 1} stage={stage} onChange={(patch) => change(i, patch)}
            onUp={i > 0 ? () => swap(i - 1) : undefined}
            onDown={i + 1 < stages.length ? () => swap(i) : undefined}
            onCopy={() => setStages([...stages.slice(0, i + 1), stage, ...stages.slice(i + 1)])}
            onRemove={stages.length > 1 ? () => setStages(stages.filter((_, j) => j !== i)) : undefined}
          />
        ))}
        <Tile style={styles.actionLow} label="Dodaj etap" onPress={() => setStages([...stages, FIRST_STAGE])}>
          <Text style={styles.actionText}>+ Etap</Text>
        </Tile>
        <Tile
          style={styles.actionLow} label={removing ? 'Potwierdź usunięcie treningu' : 'Usuń trening'}
          onPress={() => {
            if (!removing) {
              setRemoving(true);
              return;
            }
            onClose();
            store.removePlan(index);
          }}
        >
          <Text style={[styles.chipText, { color: colors.heart }]}>
            {removing ? 'Dotknij jeszcze raz, aby usunąć' : 'Usuń trening'}
          </Text>
        </Tile>
      </ScrollView>
    </Sheet>
  );
}

function MusicEditor({ onClose }: { onClose: () => void }) {
  const { songs, at120, limit, workout } = useStore();
  const plan = store.planFromMusic();
  const [status, setStatus] = useState<string | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  // The link to a playlist, null while nobody asked for one.
  const [link, setLink] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The songs of a workout are being played, and counting the tempo would hold up the treadmill.
  const locked = status !== null || workout !== null;
  const add = async (list?: string) => {
    setStatus(list ? 'Otwieram playlistę…' : 'Otwieram pliki…');
    setFailed([]);
    setNote(null);
    try {
      const missing = await store.addSongs((song, all) => setStatus(`Liczę tempo: ${song} z ${all}…`), list);
      setFailed(missing ?? []);
      if (!missing) setNote('Nie udało się otworzyć playlisty. Sprawdź internet i to, czy w YouTube Music nie jest prywatna.');
      else if (list) setLink(null);
    } catch (e) {
      Sentry.captureException(e);
    }
    setStatus(null);
  };
  const addList = () => {
    const list = listOf(link!);
    if (list) add(list);
    else setNote('To nie jest link do playlisty.');
  };
  const tool = (text: string, label: string, onPress?: () => void) => (
    <Tile style={styles.tool} label={label} disabled={locked || !onPress} onPress={onPress ?? (() => {})}>
      <Text style={styles.toolText}>{text}</Text>
    </Tile>
  );
  return (
    <Sheet title="Trening z muzyki" upright={typing} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.settings} keyboardShouldPersistTaps="handled">
        <Text style={styles.hint}>
          Prędkość podąża za tempem utworu, tak żeby kroki wypadały w rytm. Najwyżej do limitu AUTO: {decimal(limit)} km/h.
        </Text>
        <View style={styles.row}>
          <Setting label="Przy 120 krokach na minutę" unit="km/h" value={decimal(at120)} color={colors.speed} onChange={store.changeAt120} />
        </View>
        <Text style={styles.hint}>Stawiasz kroki wolniej niż muzyka? Zwiększ. Szybciej? Zmniejsz.</Text>
        {plan && <Text style={styles.label}>{planText(plan)}</Text>}
        {songs.map((song, i) => (
          <View key={song.file} style={[styles.tile, styles.item, styles.song]}>
            <View style={styles.side}>
              <Text style={styles.itemText} numberOfLines={1}>{song.name}</Text>
              <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>{songText(song, plan)}</Text>
            </View>
            {tool('↑', `Wcześniej: ${song.name}`, i > 0 ? () => store.setSongs([...songs.slice(0, i - 1), song, songs[i - 1], ...songs.slice(i + 1)]) : undefined)}
            {tool('✕', `Usuń: ${song.name}`, () => store.setSongs(songs.filter((other) => other !== song)))}
          </View>
        ))}
        {songs.some(({ sections }) => !sections.length) && (
          <Text style={styles.hint}>Utwór z nieznanym tempem nie zmienia prędkości.</Text>
        )}
        {link === null ? (
          <>
            <Tile style={styles.actionLow} label="Dodaj pliki" busy={status !== null} disabled={locked} onPress={() => add()}>
              <Text style={styles.actionText}>{status ?? '+ Pliki'}</Text>
            </Tile>
            <Tile style={styles.actionLow} label="Dodaj playlistę YouTube" disabled={locked} onPress={() => setLink('')}>
              <Text style={styles.actionText}>+ Playlista YouTube</Text>
            </Tile>
          </>
        ) : (
          <>
            {status !== null && <VideoPlayer style={styles.video} />}
            <TextInput
              style={[styles.input, styles.name]} accessibilityLabel="Link do playlisty" placeholder="Wklej link do playlisty"
              placeholderTextColor={colors.muted} value={link} editable={!locked} autoFocus autoCapitalize="none" autoCorrect={false}
              keyboardType="url" returnKeyType="done" onChangeText={setLink} onSubmitEditing={addList}
              onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
            />
            <Text style={styles.hint}>
              W YouTube Music: playlista, Udostępnij, Kopiuj link. Musi być publiczna albo niepubliczna, prywatnej nie widać.
              Film gra na ekranie treningu, więc aplikacja musi być otwarta. Mogą pojawić się reklamy, także z YouTube Premium.
            </Text>
            <View style={styles.row}>
              <Tile style={[styles.side, styles.actionLow]} label="Anuluj" disabled={status !== null} onPress={() => { setLink(null); setNote(null); }}>
                <Text style={styles.actionText}>Anuluj</Text>
              </Tile>
              <Tile
                style={[styles.wide, styles.actionLow]} label="Pobierz playlistę" busy={status !== null} disabled={locked || !link.trim()}
                onPress={addList}
              >
                <Text style={styles.actionText} numberOfLines={1} adjustsFontSizeToFit>{status ?? 'Dodaj playlistę'}</Text>
              </Tile>
            </View>
          </>
        )}
        {note && <Text style={styles.hint} accessibilityLiveRegion="polite">{note}</Text>}
        {workout && <Text style={styles.hint}>Listę zmienisz po treningu.</Text>}
        {failed.length > 0 && (
          <Text style={styles.hint} accessibilityLiveRegion="polite">
            Nie udało się dodać: {failed.join(', ')}. Pliki z Apple Music i Spotify są zabezpieczone, a część filmów działa tylko w YouTube.
          </Text>
        )}
      </ScrollView>
    </Sheet>
  );
}

function StageEditor({ number, stage, onChange, onUp, onDown, onCopy, onRemove }: {
  number: number;
  stage: Stage;
  onChange: (patch: Partial<Stage>) => void;
  onUp?: () => void;
  onDown?: () => void;
  onCopy: () => void;
  onRemove?: () => void;
}) {
  const { kind } = stage.goal;
  const move = (key: 'goal' | 'speed' | 'targetHr' | 'limit') =>
    (direction: 1 | -1) => onChange(store.movedStage(stage, key, direction));
  const tool = (text: string, label: string, onPress?: () => void) => (
    <Tile style={styles.tool} label={`${label}: etap ${number}`} disabled={!onPress} onPress={onPress ?? (() => {})}>
      <Text style={styles.toolText}>{text}</Text>
    </Tile>
  );
  const option = (text: string, selected: boolean, onPress: () => void) => (
    <Tile
      key={text} style={[styles.chip, styles.option, selected && styles.optionOn]} selected={selected}
      label={`Etap ${number}: ${text}`} onPress={onPress}
    >
      <Text style={[styles.label, selected && { color: colors.background }]}>{text}</Text>
    </Tile>
  );
  return (
    <View style={styles.stageCard}>
      <View style={styles.header}>
        <Text style={styles.actionText} accessibilityRole="header">Etap {number}</Text>
        <View style={styles.tools}>
          {tool('↑', 'Wyżej', onUp)}
          {tool('↓', 'Niżej', onDown)}
          {tool('Kopiuj', 'Kopiuj', onCopy)}
          {tool('Usuń', 'Usuń', onRemove)}
        </View>
      </View>
      <View style={styles.row}>
        {GOAL_KINDS.map((k) => option(GOALS[k].label, k === kind, () => {
          if (k !== kind) onChange({ goal: { kind: k, value: FIRST_LENGTHS[k] } });
        }))}
      </View>
      <View style={styles.row}>
        {option('Stała prędkość', stage.by === 'speed', () => onChange({ by: 'speed' }))}
        {option('Według tętna', stage.by === 'hr', () => onChange({ by: 'hr' }))}
      </View>
      <View style={styles.row}>
        <Setting
          label={GOALS[kind].label} unit={kind === 'duration' ? 'min:s' : GOALS[kind].unit} color={GOAL_COLORS[kind]}
          value={kind === 'duration' ? clock(stage.goal.value).replace(/^0/, '') : GOALS[kind].text(stage.goal.value)} onChange={move('goal')}
        />
        {stage.by === 'speed' ? (
          <Setting
            label="Prędkość" unit="km/h" value={decimal(stage.speed)} color={colors.speed} onChange={move('speed')}
          />
        ) : (
          <Setting
            label="Tętno" unit="ud./min" value={String(stage.targetHr)} color={colors.heart} onChange={move('targetHr')}
          />
        )}
      </View>
      {stage.by === 'hr' && (
        <View style={styles.row}>
          <Setting
            label="Limit prędkości" unit="km/h" value={decimal(stage.limit)} color={colors.auto} onChange={move('limit')}
          />
        </View>
      )}
    </View>
  );
}

/** Updates also download by themselves at launch and start with the next one. This applies them at once. */
function GoalSound() {
  const { goalSound } = useStore();
  const [status, setStatus] = useState<'busy' | 'failed' | null>(null);
  const choose = async () => {
    setStatus('busy');
    try {
      await store.chooseGoalSound();
      setStatus(null);
    } catch (e) {
      Sentry.logger.warn('own sound', { cause: e instanceof Error ? e.message : String(e) });
      setStatus('failed');
    }
  };
  const name = goalSound?.name ?? 'domyślny';
  return (
    <>
      <Text style={styles.section} accessibilityRole="header">Dźwięk celu</Text>
      <Tile style={[styles.item, styles.toggle, styles.sound]} label={`Dźwięk celu: ${name}. Odsłuchaj`} onPress={store.testGoalSound}>
        <Text style={[styles.itemText, styles.side]} numberOfLines={1} ellipsizeMode="middle">{name}</Text>
        <Text style={[styles.itemText, { color: colors.muted }]}>odsłuchaj</Text>
      </Tile>
      <View style={styles.row}>
        <Tile
          style={[styles.actionLow, styles.side]} label="Wybierz plik z dźwiękiem" busy={status === 'busy'} disabled={status === 'busy'}
          onPress={choose}
        >
          <Text style={styles.actionText}>Wybierz plik</Text>
        </Tile>
        {goalSound && (
          <Tile style={[styles.actionLow, styles.side]} label="Domyślny dźwięk celu" disabled={status === 'busy'} onPress={store.resetGoalSound}>
            <Text style={styles.actionText}>Domyślny</Text>
          </Tile>
        )}
      </View>
      {status === 'failed' && (
        <Text style={styles.hint} accessibilityLiveRegion="polite">Nie udało się użyć tego pliku. Wybierz inny, np. MP3, M4A albo WAV.</Text>
      )}
    </>
  );
}

function UpdateTile() {
  const { workout } = useStore();
  const { isUpdatePending } = Updates.useUpdates();
  const [status, setStatus] = useState<'checking' | 'latest' | 'failed' | null>(null);
  if (!Updates.isEnabled) return null;

  const update = async () => {
    setStatus('checking');
    try {
      const { isAvailable } = await Updates.checkForUpdateAsync();
      if (isAvailable) await Updates.fetchUpdateAsync();
      if (!isAvailable && !isUpdatePending) {
        setStatus('latest');
        return;
      }
      setStatus(null);
      // A reload drops the connection to the treadmill, and the belt may have been started in the meantime.
      if (!store.inWorkout()) await Updates.reloadAsync();
    } catch {
      setStatus('failed');
    }
  };
  const text = status === 'checking' ? 'sprawdzam…'
    : status === 'latest' ? 'najnowsza'
    : status === 'failed' ? 'nie udało się'
    : isUpdatePending ? 'wczytaj nową' : 'sprawdź';
  return (
    <>
      <Text style={styles.section} accessibilityRole="header">Aktualizacja</Text>
      <Tile
        style={[styles.item, styles.toggle]} label={`Wersja ${process.env.EXPO_PUBLIC_VERSION}. Aktualizacja: ${text}`} busy={status === 'checking'}
        disabled={status === 'checking' || workout !== null} onPress={update}
      >
        <View style={styles.side}>
          <Text style={styles.itemText}>Wersja {process.env.EXPO_PUBLIC_VERSION}</Text>
          <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit>
            {Updates.createdAt?.toLocaleString('pl-PL', { dateStyle: 'medium', timeStyle: 'short' })}
          </Text>
          {/* Updates do not change it, only a newly installed file does. */}
          <Text style={styles.label}>{Platform.OS === 'ios' ? 'IPA' : 'APK'} {Updates.runtimeVersion?.slice(0, 8)}</Text>
        </View>
        <View style={styles.busyRow}>
          {status === 'checking' && <ActivityIndicator color={colors.text} />}
          <Text style={[styles.itemText, { color: isUpdatePending ? colors.start : colors.text }]}>{text}</Text>
        </View>
      </Tile>
    </>
  );
}

function Settings({ onClose }: { onClose: () => void }) {
  const s = useStore();
  const [workouts] = useState(loadWorkouts);
  // Kept here, because a rotation mounts the content of the sheet again.
  const [report, setReport] = useState<'closed' | 'open' | 'sent'>('closed');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [musicOpen, setMusicOpen] = useState(false);
  const music = store.planFromMusic();
  const send = () => {
    Sentry.captureFeedback({ message: text.trim() });
    setText('');
    setReport('sent');
  };
  return (
    <Sheet
      title="Ustawienia" upright={report === 'open'} onClose={onClose}
      action={
        <Tile
          style={styles.settingStep} label="Zgłoś uwagę" selected={report === 'open'}
          onPress={() => setReport(report === 'open' ? 'closed' : 'open')}
        >
          <View style={styles.bubble}>
            {[0, 1, 2].map((i) => <View key={i} style={styles.bubbleDot} />)}
          </View>
          <View style={styles.bubbleTail} />
        </Tile>
      }
    >
      {report === 'open' && (
        <>
          <TextInput
            style={styles.input} accessibilityLabel="Treść zgłoszenia" placeholder="Co poprawić lub co nie działa?"
            placeholderTextColor={colors.muted} multiline autoFocus maxLength={4096} value={text} onChangeText={setText}
          />
          <Tile style={styles.actionLow} label="Wyślij zgłoszenie" disabled={!text.trim()} onPress={send}>
            <Text style={styles.actionText}>Wyślij</Text>
          </Tile>
        </>
      )}
      {report === 'sent' && (
        <Text style={styles.hint} accessibilityLiveRegion="polite">Dziękuję za zgłoszenie.</Text>
      )}
      <FlatList
        ListHeaderComponent={
          <View style={styles.settings}>
            <View style={styles.row}>
              <Setting
                label="Cel tętna" unit="ud./min" value={String(s.targetHr)} color={colors.heart}
                onChange={store.changeTargetHr}
              />
              <Setting
                label="Limit AUTO" unit="km/h" value={decimal(s.limit)} color={colors.auto}
                onChange={store.changeLimit}
              />
            </View>
            <View style={styles.row}>
              <Setting
                label="Krok − i +" unit="km/h" value={decimal(s.speedStep)} color={colors.speed}
                onChange={store.changeSpeedStep}
              />
              <Setting
                label="Po starcie" unit="km/h" value={s.startSpeed ? decimal(s.startSpeed) : 'brak'} color={colors.speed}
                onChange={store.changeStartSpeed}
              />
            </View>
            <Text style={styles.section} accessibilityRole="header">Ulubione prędkości</Text>
            {[[0, 1], [2, 3]].map((pair) => (
              <View key={pair[0]} style={styles.row}>
                {pair.map((i) => (
                  <Setting
                    key={i} label={`Kafel ${i + 1}`} unit="km/h" value={decimal(s.favorites[i])}
                    onChange={(direction) => store.changeFavorite(i, direction)}
                  />
                ))}
              </View>
            ))}
            <Text style={styles.section} accessibilityRole="header">Moje treningi</Text>
            {s.plans.map((plan, i) => <PlanTile key={i} plan={plan} onPress={() => setEditing(i)} />)}
            <Tile
              style={styles.actionLow} label="Dodaj trening"
              onPress={() => {
                store.addPlan();
                setEditing(s.plans.length);
              }}
            >
              <Text style={styles.actionText}>+ Trening</Text>
            </Tile>
            {music ? <PlanTile plan={music} onPress={() => setMusicOpen(true)} /> : canReadSongs && (
              <Tile style={styles.actionLow} label="Dodaj trening z muzyki" onPress={() => setMusicOpen(true)}>
                <Text style={styles.actionText}>+ Trening z muzyki</Text>
              </Tile>
            )}
            <GoalSound />
            <Text style={styles.section} accessibilityRole="header">Ekran</Text>
            <Tile
              style={[styles.item, styles.toggle]} label="Ekran zawsze włączony" selected={s.keepAwake}
              onPress={store.toggleKeepAwake}
            >
              <Text style={styles.itemText}>Ekran zawsze włączony</Text>
              <Text style={[styles.itemText, { color: s.keepAwake ? colors.start : colors.muted }]}>
                {s.keepAwake ? 'tak' : 'nie'}
              </Text>
            </Tile>
            {s.keepAwake && (
              <View style={styles.row}>
                <Setting
                  label="Przyciemnij po" unit="s" value={s.dimAfter ? String(s.dimAfter) : 'nigdy'}
                  onChange={store.changeDimAfter}
                />
                <Setting
                  label="Przyciemnienie" unit="%" value={String(s.dimLevel)} onChange={store.changeDimLevel}
                />
              </View>
            )}
            {s.devices.treadmill?.fitshow !== undefined && (
              <Tile
                style={[styles.item, styles.toggle]} label={`Protokół bieżni: ${s.devices.treadmill.fitshow ? 'FitShow' : 'FTMS'}`}
                disabled={s.links.treadmill !== 'on' || s.speed > 0} onPress={store.toggleFitshow}
              >
                <Text style={styles.itemText}>Protokół bieżni</Text>
                <Text style={[styles.itemText, { color: colors.muted }]}>{s.devices.treadmill.fitshow ? 'FitShow' : 'FTMS'}</Text>
              </Tile>
            )}
            <UpdateTile />
            <Text style={styles.section} accessibilityRole="header">Historia treningów</Text>
          </View>
        }
        data={workouts} keyExtractor={(w) => String(w.startedAt)}
        ListEmptyComponent={<Text style={styles.hint}>Tu pojawią się treningi zapisane z bieżni.</Text>}
        renderItem={({ item: w }) => (
          <View style={[styles.tile, styles.item]}>
            <View style={styles.header}>
              <View style={styles.fill}>
                {w.plan && <Text style={[styles.itemText, { color: colors.auto }]}>{planName(w.plan)}</Text>}
                <Text style={styles.itemText}>{agoText(w.startedAt)}</Text>
              </View>
              <ShareButton workout={w} />
            </View>
            <View style={styles.results}>
              <Text style={styles.result}>{clock(w.duration)}</Text>
              <Text style={[styles.result, { color: colors.distance }]}>{decimal(w.distance / 1000, 2)} km</Text>
              {w.duration > 0 && (
                <Text style={[styles.result, { color: colors.speed }]}>
                  śr. {decimal(averageSpeed(w))} km/h
                </Text>
              )}
              <Text style={[styles.result, { color: colors.kcal }]}>{calories(w.kcal)} kcal</Text>
              {w.hrCount > 0 && (
                <Text style={[styles.result, { color: colors.heart }]}>
                  tętno śr. {averageHr(w)}, maks. {w.hrMax}
                </Text>
              )}
            </View>
            <StageResults workout={w} />
          </View>
        )}
      />
      {musicOpen && <MusicEditor onClose={() => setMusicOpen(false)} />}
      {editing !== null && s.plans[editing] && <PlanEditor index={editing} onClose={() => setEditing(null)} />}
    </Sheet>
  );
}

function StageResults({ workout }: { workout: Workout }) {
  return stageResults(workout).map(({ stage, duration, distance, hr }, i) => (
    <View key={i} style={styles.stageResult}>
      <Text style={[styles.stageCell, styles.stageName]} numberOfLines={1} adjustsFontSizeToFit>
        {i + 1}. {targetText(stage)}
      </Text>
      <Text style={styles.stageCell} numberOfLines={1}>{clock(duration)}</Text>
      <Text style={[styles.stageCell, { color: colors.distance }]} numberOfLines={1} adjustsFontSizeToFit>
        {decimal(distance / 1000, 2)} km
      </Text>
      <Text style={[styles.stageCell, { color: colors.heart }]} numberOfLines={1}>{hr ?? '--'}</Text>
    </View>
  ));
}

function ShareButton({ workout }: { workout: Workout }) {
  const share = () => {
    Share.share({ message: resultsText(workout) }).catch((e) => Sentry.captureException(e));
  };
  return (
    <Tile style={styles.share} label="Udostępnij" onPress={share}>
      <Text style={styles.chipText}>Udostępnij</Text>
    </Tile>
  );
}

/** Opens by itself after a workout. */
function Results({ workout: w, onClose }: { workout: Workout; onClose: () => void }) {
  return (
    <Sheet title="Wyniki treningu" onClose={onClose} action={<ShareButton workout={w} />}>
      <ScrollView contentContainerStyle={styles.settings}>
        {w.plan && <Text style={[styles.itemText, { color: colors.auto }]}>{planName(w.plan)}</Text>}
        <View style={styles.row}>
          <Stat label="Czas" low value={clock(w.duration)} />
          <Stat label="Km" low value={decimal(w.distance / 1000, 2)} color={colors.distance} />
        </View>
        <View style={styles.row}>
          <Stat label="Średnio km/h" low value={decimal(averageSpeed(w))} color={colors.speed} />
          <Stat label="Kalorie" low value={calories(w.kcal)} color={colors.kcal} />
        </View>
        {w.hrCount > 0 && (
          <View style={styles.row}>
            <Stat label="Tętno średnie" low value={String(averageHr(w))} color={colors.heart} />
            <Stat label="Tętno maks." low value={String(w.hrMax)} color={colors.heart} />
          </View>
        )}
        <StageResults workout={w} />
      </ScrollView>
    </Sheet>
  );
}

// PostScript names of the fonts embedded by expo-font in app.json. Oxanium digits share one width.
const fonts = { medium: 'Oxanium-Medium', bold: 'Oxanium-Bold', extraBold: 'Oxanium-ExtraBold' };

const colors = {
  background: '#0b0f1a',
  // Measurements are dark and flat, buttons lighter with an edge.
  tile: '#121826',
  button: '#33415f',
  edge: '#52648d',
  raised: '#4568b8',
  raisedEdge: '#86a6f0',
  text: '#ffffff',
  muted: '#a9b4c8',
  // Pastel color of each measurement, the same on the main screen and in the history.
  distance: '#9ad0ff',
  speed: '#a8ecc6',
  kcal: '#ffc8a2',
  heart: '#ffa3b1',
  auto: '#ffc53d',
  start: '#3ddc84',
  stop: '#ff5a5f',
};

const GOAL_COLORS = { duration: colors.text, distance: colors.distance, kcal: colors.kcal };

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, padding: 10, gap: 10 },
  flip: { transform: [{ rotate: '180deg' }] },
  side: { flex: 1 },
  wide: { flex: 1.7 },
  narrow: { flex: 0.85 },
  fromRight: { flexDirection: 'row-reverse' },
  // Plus over minus.
  upwards: { flexDirection: 'column-reverse' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: '#000000', pointerEvents: 'none' },
  sheet: { padding: 20 },
  fill: { flex: 1, gap: 10 },
  row: { flexDirection: 'row', gap: 10 },
  tile: { backgroundColor: colors.tile, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  button: { backgroundColor: colors.button, borderWidth: 1.5, borderColor: colors.edge },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.35 },
  controls: { height: 88 },
  controlsLow: { height: 72 },
  mainRow: { height: 104 },
  menu: { height: 56 },
  menuLow: { height: 46 },
  chip: { flex: 1, paddingHorizontal: 6 },
  chipNote: { color: colors.muted, fontSize: 13, lineHeight: 16, fontFamily: fonts.medium },
  device: { flex: 1, minHeight: 64, padding: 8 },
  // Lit from above and lifted off the screen.
  raised: {
    backgroundColor: colors.raised, borderColor: colors.raisedEdge,
    boxShadow: '0 12px 22px rgba(0,0,0,0.75), inset 0 2px 0 rgba(255,255,255,0.35), inset 0 -5px 0 rgba(0,0,0,0.3)',
  },
  devicesMenu: { position: 'absolute', left: 0, right: 0 },
  devicesMenuDown: { top: 68, height: 92, transformOrigin: 'top' },
  devicesMenuLow: { top: 58, height: 76, transformOrigin: 'top' },
  devicesMenuUp: { bottom: 56, height: 76, transformOrigin: 'bottom' },
  strip: { flexDirection: 'row', height: 28, gap: 14, paddingHorizontal: 8, borderRadius: 12 },
  stripText: { flexShrink: 1, color: colors.muted, fontSize: 13, fontFamily: fonts.medium },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  statusDot: { width: 9, height: 9, borderRadius: 4.5 },
  hour: { width: 96 },
  hourText: { color: '#d3dbe8', fontSize: 33, lineHeight: 37, fontFamily: fonts.bold },
  chipText: { color: colors.text, fontSize: 17, fontFamily: fonts.bold },
  label: { color: colors.muted, fontSize: 15, fontFamily: fonts.medium },
  message: { backgroundColor: colors.auto, borderColor: colors.auto, padding: 12 },
  messageText: { color: colors.background, fontSize: 16, fontFamily: fonts.bold },
  stat: { flex: 1, paddingVertical: 6, paddingHorizontal: 2 },
  // Long values shrink to the tile.
  statRow: { maxWidth: '100%' },
  statValue: { fontSize: 67, lineHeight: 70, fontFamily: fonts.bold },
  statValueLow: { fontSize: 44, lineHeight: 46 },
  statSmall: { position: 'absolute', left: 0, right: 0, top: '100%', marginTop: -10, textAlign: 'center', fontSize: 18, lineHeight: 20 },
  favoriteText: { color: colors.text, fontSize: 50, lineHeight: 56, fontFamily: fonts.extraBold },
  setting: { flex: 1, padding: 10, gap: 6 },
  settingWide: { flex: 1.35 },
  settingRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' },
  settingStep: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.button },
  // System font: Oxanium is embedded only in heavier weights.
  settingStepText: { color: colors.text, fontSize: 28, lineHeight: 32, fontWeight: '300' },
  settingValue: { flex: 1, textAlign: 'center', fontSize: 26, fontFamily: fonts.bold },
  settings: { gap: 10, marginBottom: 10 },
  section: { color: colors.text, fontSize: 20, fontFamily: fonts.bold, marginTop: 14 },
  stepText: { color: colors.text, fontSize: 56, lineHeight: 62, fontFamily: fonts.medium },
  value: { flex: 1, paddingHorizontal: 4 },
  valueText: { color: colors.speed, fontSize: 52, lineHeight: 56, fontFamily: fonts.extraBold },
  action: { minHeight: 64, padding: 8 },
  actionLow: { minHeight: 52, padding: 4 },
  actionText: { color: colors.text, fontSize: 20, fontFamily: fonts.bold },
  main: { flex: 1, paddingHorizontal: 4, gap: 4 },
  mainText: { color: colors.background, fontSize: 26, fontFamily: fonts.extraBold },
  goalNote: { color: colors.auto, fontSize: 17, fontFamily: fonts.bold },
  plan: { minHeight: 64, paddingHorizontal: 12, paddingVertical: 8 },
  name: { height: 52, paddingVertical: 0, textAlignVertical: 'center' },
  stage: { height: 72 },
  stageLow: { height: 52 },
  stagePanel: { flex: 1, paddingHorizontal: 10 },
  stageWide: { flex: 3.8 },
  statuses: { alignItems: 'flex-start', paddingHorizontal: 8, gap: 2 },
  stageTitle: { color: colors.text, fontSize: 24, lineHeight: 30, fontFamily: fonts.bold },
  stageTitleLow: { fontSize: 19, lineHeight: 23 },
  skip: { width: 92, paddingHorizontal: 6 },
  stageCard: { gap: 10, marginTop: 14 },
  tools: { flexDirection: 'row', gap: 8 },
  tool: { minWidth: 44, height: 44, paddingHorizontal: 10, borderRadius: 12 },
  // System font: Oxanium has no arrows.
  toolText: { color: colors.text, fontSize: 16, fontWeight: '600' },
  option: { height: 44, borderRadius: 12 },
  optionOn: { backgroundColor: colors.text, borderColor: colors.text },
  stageResult: { flexDirection: 'row', alignSelf: 'stretch', gap: 8, marginTop: 4 },
  stageCell: { flex: 1, color: colors.text, fontSize: 15, fontFamily: fonts.medium, textAlign: 'right' },
  stageName: { flex: 1.6, color: colors.muted, textAlign: 'left' },
  pick: { width: 84 },
  // Still a measurement: dark and flat, the target tells that it can be touched.
  statButton: { backgroundColor: colors.tile, borderWidth: 0 },
  target: {
    position: 'absolute', top: 5, right: 5, width: 28, height: 28, borderRadius: 14, borderWidth: 2.5,
    alignItems: 'center', justifyContent: 'center',
  },
  targetRing: { width: 15, height: 15, borderRadius: 7.5, borderWidth: 2.5, alignItems: 'center', justifyContent: 'center' },
  targetDot: { width: 4, height: 4, borderRadius: 2 },
  statValueLeft: { fontSize: 58, lineHeight: 60 },
  goalBar: { alignSelf: 'stretch', height: 7, marginVertical: 3, marginHorizontal: 14, borderRadius: 4, backgroundColor: colors.button },
  goalBarDone: { height: 7, borderRadius: 4, backgroundColor: colors.start },
  // Over the whole screen, past the margins of the safe area.
  shade: { position: 'absolute', top: -150, bottom: -150, left: -150, right: -150, backgroundColor: '#1b1f29d9' },
  overShade: { zIndex: 1 },
  behind: { opacity: 0.25 },
  popupPlace: { position: 'absolute', top: 0, left: 0, right: 0, justifyContent: 'center' },
  popup: { bottom: 124 },
  popupLow: { bottom: 92 },
  popupWide: { bottom: 0, left: '16.5%', right: '16.5%' },
  goalPanel: { gap: 10, padding: 12, borderRadius: 18, borderWidth: 1.5, borderColor: colors.edge, backgroundColor: '#1a2236' },
  quickGoals: { height: 72 },
  quickGoalText: { fontSize: 30, lineHeight: 34, fontFamily: fonts.bold },
  quickHourText: { fontSize: 22 },
  remove: { borderColor: colors.stop },
  removeText: { color: colors.stop },
  share: { height: 44, paddingHorizontal: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', alignSelf: 'stretch', gap: 10 },
  bubble: {
    width: 24, height: 18, borderRadius: 6, backgroundColor: colors.text,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2.5,
  },
  bubbleDot: { width: 3, height: 3, borderRadius: 1.5, backgroundColor: colors.button },
  bubbleTail: {
    width: 0, height: 0, marginLeft: -8, marginBottom: -2,
    borderTopWidth: 6, borderRightWidth: 7, borderTopColor: colors.text, borderRightColor: 'transparent',
  },
  input: {
    height: 110, flexShrink: 0, padding: 14, borderRadius: 18, backgroundColor: colors.tile, textAlignVertical: 'top',
    color: colors.text, fontSize: 18, fontFamily: fonts.medium,
  },
  title: { color: colors.text, fontSize: 28, fontFamily: fonts.extraBold },
  hint: { color: colors.muted, fontSize: 16, fontFamily: fonts.medium, marginBottom: 10 },
  item: { minHeight: 64, padding: 12, marginBottom: 10 },
  toggle: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 18, marginBottom: 0 },
  results: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 14, rowGap: 2, marginTop: 4 },
  result: { color: colors.text, fontSize: 16, fontFamily: fonts.medium },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sound: { gap: 12 },
  // YouTube allows no smaller player than 200×200.
  video: { height: 200 },
  videoWide: { flex: 2.55, minWidth: 200 },
  song: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 0 },
  itemText: { color: colors.text, fontSize: 18, fontFamily: fonts.bold },
});
