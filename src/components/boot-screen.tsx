import * as SplashScreen from 'expo-splash-screen';
import { Component, useEffect, useRef, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import {
  DocumentShape,
  HandShape,
  SPLASH_COLOR,
  SPLASH_GLYPH_LINES,
  SPLASH_GLYPH_WIDTH,
  VIEW_BOX,
  useBootScreenDone,
} from '@/components/splash-overlay';

// The start screen: from the first frame the app can draw until the opening animation is in place
// (fonts, database, first Home). It looks exactly like the native splash (app.json: the blue and
// the white glyph, 120 pt wide in the middle), so hiding the native one can't be seen; on a slow
// phone a thin white bar under the glyph then shows that the app is starting.
// - the bar fades in only after BAR_DELAY_MS: a fast phone is in the opening animation by then;
// - Riduci movimento: the bar doesn't slide, it pulses slowly;
// - no text (the fonts aren't loaded yet), hidden from VoiceOver and TalkBack like the native splash;
// - everything moves on the UI thread (Reanimated): no timer or work on the JS thread;
// - it goes away for good once the opening animation is in place (SplashOverlay) or the database
//   error replaces the app (endBootScreen); if it fails it draws nothing, as before it existed.
const BAR_DELAY_MS = 600;
const BAR_FADE_MS = 250;
const BAR_WIDTH = 120;
const BAR_HEIGHT = 3;
const BAR_GAP = 28; // under the glyph
const SEGMENT_WIDTH = 40;
const SLIDE_MS = 1100; // one pass of the segment, left to right
const PULSE_MS = 900; // Riduci movimento: one way of the pulse

const GLYPH_HEIGHT = (SPLASH_GLYPH_WIDTH * VIEW_BOX.height) / VIEW_BOX.width;

export function BootScreen() {
  return (
    <BootScreenBoundary>
      <BootScreenWhileStarting />
    </BootScreenBoundary>
  );
}

// An error in the start screen never stops the app: it is simply not drawn
class BootScreenBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function BootScreenWhileStarting() {
  const done = useBootScreenDone();
  return done ? null : <StartScreen />;
}

function StartScreen() {
  const reduceMotion = useReducedMotion(); // read once at startup, without waiting
  const bar = useSharedValue(0); // the bar: 0 hidden, 1 shown
  const move = useSharedValue(0); // the segment's pass, or the pulse
  const hidden = useRef(false);

  useEffect(() => {
    bar.set(withDelay(BAR_DELAY_MS, withTiming(1, { duration: BAR_FADE_MS })));
    move.set(
      withDelay(
        BAR_DELAY_MS,
        reduceMotion
          ? withRepeat(withTiming(1, { duration: PULSE_MS, easing: Easing.inOut(Easing.sin) }), -1, true)
          : withRepeat(withTiming(1, { duration: SLIDE_MS, easing: Easing.inOut(Easing.quad) }), -1, false),
      ),
    );
    return () => {
      cancelAnimation(bar);
      cancelAnimation(move);
    };
  }, [reduceMotion, bar, move]);

  const trackStyle = useAnimatedStyle(() => ({ opacity: bar.get() }));
  const segmentStyle = useAnimatedStyle(() =>
    reduceMotion
      ? { opacity: 1 - 0.6 * move.get() }
      : { transform: [{ translateX: -SEGMENT_WIDTH + move.get() * (BAR_WIDTH + SEGMENT_WIDTH) }] },
  );

  // Drawn and laid out: the native splash can go, this screen looks the same
  function hideNativeSplash() {
    if (hidden.current) return;
    hidden.current = true;
    try {
      SplashScreen.hide();
    } catch {
      // the opening animation hides it, as before
    }
  }

  return (
    <View
      style={[StyleSheet.absoluteFill, styles.screen]}
      onLayout={hideNativeSplash}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <View>
        <HandShape width={SPLASH_GLYPH_WIDTH} height={GLYPH_HEIGHT} />
        <View style={StyleSheet.absoluteFill}>
          <DocumentShape width={SPLASH_GLYPH_WIDTH} height={GLYPH_HEIGHT} lineColor={SPLASH_GLYPH_LINES} />
        </View>
      </View>
      {/* Under the glyph, out of the layout: the glyph stays exactly where the native one is */}
      <Animated.View style={[styles.track, trackStyle]}>
        <Animated.View style={[styles.segment, reduceMotion && styles.segmentStill, segmentStyle]} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: SPLASH_COLOR,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2000,
  },
  track: {
    position: 'absolute',
    top: '50%',
    marginTop: GLYPH_HEIGHT / 2 + BAR_GAP,
    width: BAR_WIDTH,
    height: BAR_HEIGHT,
    borderRadius: BAR_HEIGHT / 2,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    overflow: 'hidden',
  },
  segment: {
    width: SEGMENT_WIDTH,
    height: BAR_HEIGHT,
    borderRadius: BAR_HEIGHT / 2,
    backgroundColor: '#FFFFFF',
  },
  segmentStill: {
    width: BAR_WIDTH,
  },
});
