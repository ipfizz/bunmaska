import type { Rect } from '../native';
import type { Point } from '../services';

// Electron's public geometry is in DIPs; a per-monitor-aware Win32 process works in pixels. Each
// monitor keeps its top-left pixel as its DIP origin and distances inside it divide by its scale:
// exact for one monitor or one scale, while with mixed scales a monitor beside the primary keeps
// its pixel origin (Electron lays monitors edge to edge in DIPs).

/** One monitor in pixels, with its scale (its DPI over 96). */
export type ScaledMonitor = {
  readonly bounds: Rect;
  readonly workArea: Rect;
  readonly scale: number;
};

/** The scale for a DPI; `1` when Windows reports none. */
export const dpiScale = (dpi: number): number => (dpi > 0 ? dpi / 96 : 1);

const scaleRect = (rect: Rect, origin: Point, factor: number): Rect => ({
  x: Math.round(origin.x + (rect.x - origin.x) * factor),
  y: Math.round(origin.y + (rect.y - origin.y) * factor),
  width: Math.round(rect.width * factor),
  height: Math.round(rect.height * factor),
});

/** A pixel rect on `monitor`, in DIPs. */
export const rectToDip = (rect: Rect, monitor: ScaledMonitor): Rect =>
  scaleRect(rect, monitor.bounds, 1 / monitor.scale);

/** A DIP rect on `monitor`, in pixels. */
export const rectToPhysical = (rect: Rect, monitor: ScaledMonitor): Rect =>
  scaleRect(rect, monitor.bounds, monitor.scale);

const distanceTo = (rect: Rect, point: Point): number => {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
};

/** The monitor whose bounds, in `space`, hold `point`, else the nearest; none for no monitors. */
export const monitorAt = (
  monitors: readonly ScaledMonitor[],
  point: Point,
  space: 'physical' | 'dip',
): ScaledMonitor | undefined => {
  let nearest: ScaledMonitor | undefined;
  let best = Number.POSITIVE_INFINITY;
  for (const monitor of monitors) {
    const bounds = space === 'dip' ? rectToDip(monitor.bounds, monitor) : monitor.bounds;
    const distance = distanceTo(bounds, point);
    if (distance < best) {
      best = distance;
      nearest = monitor;
    }
  }
  return nearest;
};
