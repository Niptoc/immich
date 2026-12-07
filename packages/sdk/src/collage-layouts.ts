import {
  boundCollageFrame,
  type CollageFrame,
  type CollageSource,
} from './collage.js';

export const airyCollageLayouts = [
  'constellation',
  'corona',
  'cascade',
  'wave',
  'gallery',
  'fan',
  'islands',
  'corner',
  'horizons',
  'spiral',
] as const;
export type AiryCollageLayout = (typeof airyCollageLayouts)[number];
export const collageLayoutIds = [
  'grid',
  'hero',
  'columns',
  'strip',
  ...airyCollageLayouts,
] as const;
export function isAiryCollageLayout(
  layout: string,
): layout is AiryCollageLayout {
  return (airyCollageLayouts as readonly string[]).includes(layout);
}

/** Airy compositions use the whole artboard as their reference, preserving intentional empty areas. */
export function airyCollageFrames(
  layout: AiryCollageLayout,
  sources: Pick<CollageSource, 'width' | 'height'>[],
  theme: { width: number; height: number },
): CollageFrame[] {
  const n = sources.length,
    frames: CollageFrame[] = [];
  if (!n) return frames;
  if (n > 10) throw new Error('10 photos maximum.');
  const spread = (i: number, count: number) =>
    count === 1 ? 0.5 : i / (count - 1);
  function add(
    x: number,
    y: number,
    boxWidth: number,
    boxHeight: number,
    rotation = 0,
  ) {
    const source = sources[frames.length],
      aspect = source.width / source.height,
      ratio = theme.width / theme.height;
    const width = Math.max(
      0.04,
      Math.min(boxWidth, (boxHeight * aspect) / ratio),
    );
    const height = Math.max(
      0.04,
      Math.min(boxHeight, (width * ratio) / aspect),
    );
    frames.push(
      boundCollageFrame(
        {
          id: `frame-${frames.length}`,
          x: x - width / 2,
          y: y - height / 2,
          width,
          height,
          rotation,
          z: frames.length,
        },
        theme,
      ),
    );
  }
  if (n === 1) {
    add(layout === 'corner' ? 0.25 : 0.5, 0.52, 0.48, 0.61);
    return frames;
  }
  if (layout === 'constellation') {
    add(0.27, 0.53, 0.38, 0.57);
    const m = n - 1,
      cols = m <= 3 ? 1 : m <= 6 ? 2 : 3,
      rows = Math.ceil(m / cols);
    for (let i = 0; i < m; i++)
      add(
        cols === 1
          ? 0.72
          : cols === 2
            ? 0.6 + (i % cols) * 0.24
            : 0.55 + (i % cols) * 0.155,
        0.31 + Math.floor(i / cols) * (0.51 / Math.max(1, rows - 1)),
        cols === 1 ? 0.28 : cols === 2 ? 0.19 : 0.13,
        rows <= 2 ? 0.28 : 0.2,
      );
  } else if (layout === 'corona') {
    const size = n <= 4 ? 0.25 : n <= 7 ? 0.2 : 0.155;
    for (let i = 0; i < n; i++) {
      const a = ((-145 + 290 * spread(i, n)) * Math.PI) / 180;
      add(
        0.5 + 0.33 * Math.sin(a),
        0.5 - 0.32 * Math.cos(a),
        size,
        size * 0.94,
      );
    }
  } else if (layout === 'cascade') {
    const groups = n > 5 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const g = groups === 1 ? 0 : Math.floor(i / 5),
        local = groups === 1 ? i : i % 5,
        count = groups === 1 ? n : Math.min(5, n - g * 5),
        t = spread(local, count);
      add(
        0.18 + 0.64 * t,
        groups === 1 ? 0.29 + 0.38 * t : 0.29 + g * 0.4 + 0.09 * t,
        count <= 3 ? 0.25 : 0.16,
        groups === 1 ? 0.3 : 0.2,
        i % 2 ? 3 : -3,
      );
    }
  } else if (layout === 'wave' || layout === 'fan') {
    const groups = n >= 6 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const g = groups === 1 ? 0 : Math.floor(i / 5),
        local = groups === 1 ? i : i % 5,
        count = groups === 1 ? n : Math.min(5, n - g * 5),
        t = spread(local, count);
      if (layout === 'wave')
        add(
          0.14 + 0.72 * t,
          (groups === 1 ? 0.54 : 0.35 + g * 0.34) +
            0.045 * Math.sin(2 * Math.PI * t),
          count <= 3 ? 0.24 : 0.15,
          0.24,
        );
      else
        add(
          0.15 + 0.7 * t,
          (groups === 1 ? 0.58 : 0.36 + g * 0.36) -
            0.075 * Math.sin(Math.PI * t),
          count === 3 ? 0.25 : count === 4 ? 0.19 : 0.145,
          0.29,
          -8 + 16 * t,
        );
    }
  } else if (layout === 'gallery') {
    const rows = n <= 5 ? 1 : 2;
    for (let i = 0; i < n; i++) {
      const row = rows === 1 ? 0 : Math.floor(i / 5),
        local = rows === 1 ? i : i % 5,
        count = rows === 1 ? n : Math.min(5, n - row * 5),
        w =
          count === 1
            ? 0.4
            : count === 2
              ? 0.28
              : count === 3
                ? 0.22
                : count === 4
                  ? 0.17
                  : 0.13;
      const source = sources[i],
        h = Math.min(
          (w * (theme.width / theme.height)) / (source.width / source.height),
          rows === 1 ? 0.45 : 0.25,
        );
      add(
        0.17 + 0.66 * spread(local, count),
        (rows === 1 ? 0.74 : 0.47 + row * 0.37) - h / 2,
        w,
        h,
      );
    }
  } else if (layout === 'islands') {
    const groups = n <= 6 ? 2 : 3,
      centers =
        groups === 2
          ? [
              [0.27, 0.43],
              [0.74, 0.68],
            ]
          : [
              [0.24, 0.38],
              [0.74, 0.37],
              [0.51, 0.79],
            ];
    for (let i = 0; i < n; i++) {
      const g = i % groups,
        local = Math.floor(i / groups),
        count = Math.ceil((n - g) / groups),
        [cx, cy] = centers[g];
      if (count === 1) add(cx, cy, 0.32, 0.31);
      else if (local === 0)
        add(cx - 0.035, cy - 0.08, count <= 2 ? 0.29 : 0.25, 0.22);
      else add(cx + (local - count / 2) * 0.14, cy + 0.12, 0.13, 0.14);
    }
  } else if (layout === 'corner') {
    const vertical = Math.ceil(n / 2),
      bottom = n - vertical;
    for (let i = 0; i < n; i++)
      if (i < vertical)
        add(
          0.2,
          0.22 + 0.48 * spread(i, vertical),
          vertical <= 2 ? 0.24 : 0.17,
          vertical <= 2 ? 0.29 : vertical >= 5 ? 0.105 : 0.13,
        );
      else
        add(
          (bottom >= 4 ? 0.39 : 0.43) +
            (bottom >= 4 ? 0.5 : 0.39) * spread(i - vertical, bottom),
          0.79,
          bottom <= 2 ? 0.23 : bottom >= 4 ? 0.11 : 0.13,
          0.18,
        );
  } else if (layout === 'horizons') {
    const rows = Math.min(3, Math.ceil(n / 3)),
      cols = Math.ceil(n / rows);
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols),
        local = i % cols,
        count = Math.min(cols, n - row * cols),
        w = count === 1 ? 0.43 : count === 2 ? 0.3 : count === 3 ? 0.23 : 0.17;
      add(
        0.5 +
          (local - (count - 1) / 2) * (w + 0.045) +
          (row % 2 ? 0.03 : -0.03),
        0.36 + 0.43 * spread(row, rows),
        w,
        0.24,
      );
    }
  } else {
    const size = n <= 5 ? 0.25 : n <= 7 ? 0.2 : 0.16;
    for (let i = 0; i < n; i++) {
      const t = spread(i, n),
        a = ((-160 + 310 * t) * Math.PI) / 180,
        r = 0.2 + 0.13 * t;
      add(
        0.5 + r * Math.cos(a),
        0.51 + r * Math.sin(a),
        size,
        size * 0.95,
        -4 + 8 * t,
      );
    }
  }
  return frames;
}
