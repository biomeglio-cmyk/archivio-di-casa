import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from 'react-native';

import { centreOffset, pageAt, stackHeight } from '@/view/zoom-math';

type Props = {
  zoom: number; // 1–2
  screenWidth: number;
  screenHeight: number;
  topBar: number; // room for the top bar (not zoomed)
  bottomBar: number; // room for the zoom bar (not zoomed)
  gap: number; // between pages at 100%
  heights: readonly number[]; // the pages at 100%, for "Pag. X" and the edges
  onPage: (page: number) => void; // the page under the middle of the screen changed
  children: ReactNode; // the pages, already drawn at this zoom
};

// Android "Visualizza": the scroll view there has no zoom (ScrollView.scrollResponderZoomTo throws),
// so the zoom draws the pages larger and they are moved in two directions: a vertical scroll view
// with a horizontal one inside (that one scrolls only above 100%). At 100% the same layout as the
// one scroll view before. After a zoom the point in the middle of the screen stays where it was.
// Nothing here may throw: a failed scroll leaves the pages readable at their new size.
export function AndroidZoomPages({ zoom, screenWidth, screenHeight, topBar, bottomBar, gap, heights, onPage, children }: Props) {
  const vertical = useRef<ScrollViewInstance>(null);
  const horizontal = useRef<ScrollViewInstance>(null);
  const offset = useRef({ x: 0, y: 0 });
  const shownZoom = useRef(zoom);
  // Where a zoom wants to scroll: kept until reached, because the content gets its new size
  // after the first try (that one is cut at the old edges); a drag of the user drops it
  const pending = useRef<{ x: number | null; y: number | null }>({ x: null, y: null });
  const stack = stackHeight(heights, gap);

  useLayoutEffect(() => {
    if (shownZoom.current === zoom) return;
    try {
      const target = centreOffset(offset.current, shownZoom.current, zoom, { screenWidth, screenHeight, topBar, bottomBar, stackHeight: stack });
      pending.current = { x: target.x, y: target.y };
    } catch {
      pending.current = { x: null, y: null };
    }
    shownZoom.current = zoom;
    scrollToPending(horizontal.current, vertical.current, offset.current, pending.current);
  }, [zoom, screenWidth, screenHeight, topBar, bottomBar, stack]);

  function onVerticalScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    try {
      const y = event.nativeEvent.contentOffset.y;
      offset.current.y = y;
      if (pending.current.y !== null && Math.abs(pending.current.y - y) < 1) pending.current.y = null;
      if (heights.length > 0) onPage(pageAt(y, screenHeight, heights, zoom, topBar, gap));
    } catch {
      // "Pag. X" stays as it was
    }
  }

  function onHorizontalScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    try {
      const x = event.nativeEvent.contentOffset.x;
      offset.current.x = x;
      if (pending.current.x !== null && Math.abs(pending.current.x - x) < 1) pending.current.x = null;
    } catch {
      // the next scroll event updates it
    }
  }

  const dropPending = () => {
    pending.current = { x: null, y: null };
  };
  const retry = () => scrollToPending(horizontal.current, vertical.current, offset.current, pending.current);

  return (
    <ScrollView
      ref={vertical}
      style={StyleSheet.absoluteFill}
      onScroll={onVerticalScroll}
      onScrollBeginDrag={dropPending}
      onContentSizeChange={retry}
      scrollEventThrottle={32}>
      <ScrollView
        ref={horizontal}
        horizontal
        scrollEnabled={zoom > 1}
        showsHorizontalScrollIndicator={false}
        onScroll={onHorizontalScroll}
        onScrollBeginDrag={dropPending}
        onContentSizeChange={retry}
        scrollEventThrottle={32}>
        <View
          style={[
            styles.pages,
            { width: screenWidth * zoom, paddingTop: topBar, paddingBottom: bottomBar, gap: gap * zoom },
          ]}>
          {children}
        </View>
      </ScrollView>
    </ScrollView>
  );
}

// Scrolls each direction still waiting for its place; an axis already there is done
function scrollToPending(
  horizontal: ScrollViewInstance | null,
  vertical: ScrollViewInstance | null,
  offset: { x: number; y: number },
  pending: { x: number | null; y: number | null },
) {
  try {
    if (pending.x !== null) {
      if (Math.abs(pending.x - offset.x) < 1) pending.x = null;
      else horizontal?.scrollTo({ x: pending.x, animated: false });
    }
    if (pending.y !== null) {
      if (Math.abs(pending.y - offset.y) < 1) pending.y = null;
      else vertical?.scrollTo({ y: pending.y, animated: false });
    }
  } catch {
    // the pages stay readable where they are, at the new size
    pending.x = null;
    pending.y = null;
  }
}

const styles = StyleSheet.create({
  pages: {
    alignItems: 'center',
  },
});
