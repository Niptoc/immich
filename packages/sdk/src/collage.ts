/** Shared, versioned collage geometry. No browser or server dependencies. */
import {
  airyCollageFrames,
  isAiryCollageLayout,
  type AiryCollageLayout,
} from './collage-layouts.js';
export type CollageBorder = { color: string; width: number };
export type CollageBackgroundItem = {
  id: string;
  name: string;
  category: string;
  scope: 'shared' | 'private';
  builtin: string | null;
  inUse: boolean;
};
export type CollageLayout =
  'grid' | 'hero' | 'columns' | 'strip' | AiryCollageLayout;
export type CollageFrame = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  z: number;
  border?: CollageBorder;
};
export type CollageLayer = {
  id: string;
  type: 'text' | 'sticker';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  z: number;
  text: string;
  font: 'DejaVu Sans' | 'DejaVu Serif' | 'DejaVu Sans Mono';
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: 'left' | 'center' | 'right';
  stickerId?: string;
};
export type CollageTheme = {
  version: 1;
  name: string;
  width: number;
  height: number;
  format: 'jpeg' | 'png';
  layout: CollageLayout | 'free';
  adaptation?: { enabled: boolean; layout: CollageLayout };
  photoBorder?: CollageBorder;
  marginMm: number;
  gapMm: number;
  background: {
    color: string;
    resourceId?: string;
    fit: 'cover' | 'contain' | 'repeat';
  };
  frames: CollageFrame[];
  layers: CollageLayer[];
};
export type CollagePhoto = {
  frameId: string;
  assetId: string;
  zoom: number;
  rotation: number;
  positionX: number;
  positionY: number;
  /** Absent in older saved operations, which retain their original cover framing. */
  fit?: 'contain' | 'cover';
};
export type CollageDocument = {
  themeId: string;
  revisionId: string;
  theme: CollageTheme;
  photos: CollagePhoto[];
};
export type CollageSource = {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Union of known visible faces, normalized in the oriented original. No identity data. */
  focus?: { x: number; y: number; width: number; height: number };
};
export type CollageThemeItem = {
  id: string;
  ownerId: string;
  revisionId: string;
  published: boolean;
  definition: CollageTheme;
  rating: number;
  uses: number;
  weeklyUses: number;
  group: 'personal' | 'weekly' | 'other';
};
export type CollageCatalog = {
  generatedAt: string;
  periodStart: string;
  sources: CollageSource[];
  themes: CollageThemeItem[];
};
export type CollageOperation = {
  id: string;
  status:
    'pending' | 'rendering' | 'tagging' | 'complete' | 'cancelled' | 'failed';
  assetId: string | null;
  error: string | null;
  progress: number;
};

export function collageFrames(
  count: number,
  layout: CollageTheme['layout'],
  width: number,
  height: number,
  marginMm = 10,
  gapMm = 3,
  columnsHint?: number,
): CollageFrame[] {
  if (!Number.isInteger(count) || count < 1 || count > 10)
    throw new Error('1 à 10 photos sont nécessaires.');
  if (isAiryCollageLayout(layout))
    return airyCollageFrames(
      layout,
      Array.from({ length: count }, () => ({ width: 1600, height: 1200 })),
      { width, height },
    );
  if (
    columnsHint !== undefined &&
    (!Number.isInteger(columnsHint) || columnsHint < 1 || columnsHint > count)
  )
    throw new Error('Nombre de colonnes invalide.');
  const mmWidth = (width / 300) * 25.4,
    mmHeight = (height / 300) * 25.4;
  const mx = marginMm / mmWidth,
    my = marginMm / mmHeight,
    gx = gapMm / mmWidth,
    gy = gapMm / mmHeight;
  const cells: number[][] = [];
  if (layout === 'hero' && count > 2) {
    cells.push([0, 0, 0.6, 1]);
    const rows = Math.ceil((count - 1) / 2);
    for (let i = 1; i < count; i++) {
      const k = i - 1,
        columns = Math.min(2, count - 1 - Math.floor(k / 2) * 2);
      cells.push([
        0.6 + ((k % 2) * 0.4) / columns,
        Math.floor(k / 2) / rows,
        0.4 / columns,
        1 / rows,
      ]);
    }
  } else {
    const columns =
      columnsHint ??
      (layout === 'strip'
        ? width >= height
          ? count
          : 1
        : layout === 'columns'
          ? Math.min(3, count)
          : Math.min(count, Math.ceil(Math.sqrt((count * width) / height))));
    const rows = Math.ceil(count / columns);
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / columns),
        n = Math.min(columns, count - row * columns);
      cells.push([(i % columns) / n, row / rows, 1 / n, 1 / rows]);
    }
  }
  const result = cells.map(([x, y, w, h], i) => {
    const left = x > 1e-8 ? gx / 2 : 0,
      right = x + w < 1 - 1e-8 ? gx / 2 : 0;
    const top = y > 1e-8 ? gy / 2 : 0,
      bottom = y + h < 1 - 1e-8 ? gy / 2 : 0;
    return {
      id: `frame-${i}`,
      x: mx + x * (1 - 2 * mx) + left,
      y: my + y * (1 - 2 * my) + top,
      width: w * (1 - 2 * mx) - left - right,
      height: h * (1 - 2 * my) - top - bottom,
      rotation: 0,
      z: i,
    };
  });
  if (result.some((f) => f.width < 0.04 || f.height < 0.04))
    throw new Error(
      'Augmentez le format ou réduisez les marges et espacements.',
    );
  return result;
}
/** Assign sources to frames with the least aspect-ratio crop; at most 10! reduced to 2^10 states. */
function assignFrames(
  frames: CollageFrame[],
  sources: CollageSource[],
  theme: CollageTheme,
) {
  const count = Math.min(frames.length, sources.length),
    costs = new Map<number, { cost: number; order: number[] }>();
  costs.set(0, { cost: 0, order: [] });
  for (let mask = 0; mask < 1 << count; mask++) {
    const state = costs.get(mask);
    if (!state || state.order.length === count) continue;
    const source = sources[state.order.length];
    for (let i = 0; i < count; i++) {
      if (mask & (1 << i)) continue;
      const frame = frames[i],
        next = mask | (1 << i);
      const cost =
        state.cost +
        Math.abs(
          Math.log(
            (frame.width * theme.width * source.height) /
              (frame.height * theme.height * source.width),
          ),
        );
      if (cost < (costs.get(next)?.cost ?? Infinity))
        costs.set(next, { cost, order: [...state.order, i] });
    }
  }
  return costs.get((1 << count) - 1)!;
}
/** Retains the theme's decorated photo area, background and overlays while adapting its capacity. */
export function adaptCollageTheme(
  theme: CollageTheme,
  sources: CollageSource[],
  layout?: CollageLayout,
): CollageTheme {
  if (sources.length > 10) throw new Error('10 photos maximum.');
  const copy = structuredClone(theme);
  if (!sources.length) return { ...copy, frames: [] };
  // A genuinely blank theme remains a manual canvas until an arrangement is requested.
  if (
    !layout &&
    (!theme.frames.length || theme.frames.length === sources.length)
  ) {
    if (theme.frames.length)
      copy.frames = assignFrames(copy.frames, sources, theme).order.map(
        (i) => copy.frames[i],
      );
    return copy;
  }
  const style =
    layout ??
    theme.adaptation?.layout ??
    (theme.layout === 'free' ? 'grid' : theme.layout);
  if (isAiryCollageLayout(style)) {
    copy.frames = airyCollageFrames(style, sources, theme).map((f, i) => ({
      ...f,
      border: theme.frames[i]?.border ?? theme.photoBorder,
    }));
    for (const f of copy.frames) {
      let suffix = 0;
      while (theme.layers.some((l) => l.id === f.id))
        f.id = `airy-${copy.frames.indexOf(f)}-${++suffix}`;
    }
    copy.layout = style;
    copy.adaptation = { enabled: true, layout: style };
    return copy;
  }
  const region = theme.frames.length
    ? {
        x: Math.min(...theme.frames.map((f) => f.x)),
        y: Math.min(...theme.frames.map((f) => f.y)),
        right: Math.max(...theme.frames.map((f) => f.x + f.width)),
        bottom: Math.max(...theme.frames.map((f) => f.y + f.height)),
      }
    : {
        x: (theme.marginMm * 300) / 25.4 / theme.width,
        y: (theme.marginMm * 300) / 25.4 / theme.height,
        right: 1 - (theme.marginMm * 300) / 25.4 / theme.width,
        bottom: 1 - (theme.marginMm * 300) / 25.4 / theme.height,
      };
  const rw = region.right - region.x,
    rh = region.bottom - region.y;
  let best: CollageFrame[] | undefined,
    bestCost = Infinity;
  const options =
    style === 'grid'
      ? Array.from({ length: sources.length }, (_, i) => i + 1)
      : [undefined];
  for (const columns of options) {
    try {
      const frames = collageFrames(
        sources.length,
        style,
        theme.width * rw,
        theme.height * rh,
        0,
        theme.gapMm,
        columns,
      ).map((f) => ({
        ...f,
        x: region.x + f.x * rw,
        y: region.y + f.y * rh,
        width: f.width * rw,
        height: f.height * rh,
      }));
      if (frames.some((f) => f.width < 0.04 || f.height < 0.04)) continue;
      const assignment = assignFrames(frames, sources, theme);
      if (assignment.cost < bestCost) {
        bestCost = assignment.cost;
        best = assignment.order.map((i) => frames[i]);
      }
    } catch {
      /* Try another grid within the same decorated area. */
    }
  }
  if (!best)
    throw new Error(
      'Augmentez la zone des photos ou réduisez les espacements.',
    );
  copy.frames = best.map((f, i) => {
    let id = `frame-${i}`;
    let suffix = 0;
    while (theme.layers.some((l) => l.id === id))
      id = `adaptive-${i}-${++suffix}`;
    return {
      ...f,
      id,
      z: i,
      border: theme.frames[i]?.border ?? theme.photoBorder,
    };
  });
  copy.layout = style;
  copy.adaptation = { enabled: true, layout: style };
  return copy;
}
export function newCollagePhoto(
  source: CollageSource,
  frame: CollageFrame,
  theme: CollageTheme,
): CollagePhoto {
  const photo: CollagePhoto = {
    frameId: frame.id,
    assetId: source.id,
    fit: 'cover',
    zoom: 1,
    rotation: 0,
    positionX: 0.5,
    positionY: 0.5,
  };
  if (source.focus) {
    const { scale } = collageImageTransform(photo, frame, theme, source);
    const position = (
      start: number,
      size: number,
      dimension: number,
      window: number,
    ) => {
      const overflow = dimension * scale - window;
      if (overflow < 1e-6) return 0.5;
      return Math.max(
        0,
        Math.min(
          1,
          0.5 + ((start + size / 2 - 0.5) * dimension * scale) / overflow,
        ),
      );
    };
    photo.positionX = position(
      source.focus.x,
      source.focus.width,
      source.width,
      frame.width * theme.width,
    );
    photo.positionY = position(
      source.focus.y,
      source.focus.height,
      source.height,
      frame.height * theme.height,
    );
  }
  return photo;
}
export function adaptCollageDocument(
  doc: CollageDocument,
  sources: CollageSource[],
  layout?: CollageLayout,
): CollageDocument {
  const theme = adaptCollageTheme(doc.theme, sources, layout);
  const old = doc.photos;
  const photos = theme.frames.slice(0, sources.length).map((frame, i) => {
    const previous = old.find((p) => p.assetId === sources[i].id);
    const previousFrame = doc.theme.frames.find(
      (f) => f.id === previous?.frameId,
    );
    frame.border = previousFrame?.border ?? theme.photoBorder ?? frame.border;
    return previous
      ? { ...previous, frameId: frame.id }
      : newCollagePhoto(sources[i], frame, theme);
  });
  return { ...doc, theme, photos };
}
export function newCollageTheme(
  count: number,
  layout: CollageTheme['layout'] = 'hero',
): CollageTheme {
  return {
    version: 1,
    name: layout === 'free' ? 'Thème vierge' : 'Grand paysage',
    width: 3600,
    height: 2700,
    format: 'jpeg',
    layout,
    marginMm: 10,
    gapMm: 3,
    background: { color: '#f3ecdf', fit: 'cover' },
    frames: layout === 'free' ? [] : collageFrames(count, layout, 3600, 2700),
    layers: [],
  };
}
export function collageImageTransform(
  photo: CollagePhoto,
  frame: CollageFrame,
  theme: CollageTheme,
  source: Pick<CollageSource, 'width' | 'height'>,
) {
  const w = frame.width * theme.width,
    h = frame.height * theme.height,
    angle = (photo.rotation * Math.PI) / 180;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const projectedWidth = Math.abs(cos) * w + Math.abs(sin) * h,
    projectedHeight = Math.abs(sin) * w + Math.abs(cos) * h;
  const scale =
    (photo.fit === 'contain'
      ? Math.min(
          w / (Math.abs(cos) * source.width + Math.abs(sin) * source.height),
          h / (Math.abs(sin) * source.width + Math.abs(cos) * source.height),
        )
      : Math.max(
          projectedWidth / source.width,
          projectedHeight / source.height,
        )) * photo.zoom;
  const dx =
      (0.5 - photo.positionX) *
      Math.max(0, source.width * scale - projectedWidth),
    dy =
      (0.5 - photo.positionY) *
      Math.max(0, source.height * scale - projectedHeight);
  const a = scale * cos,
    b = scale * sin,
    c = -scale * sin,
    d = scale * cos;
  const containX =
      (photo.positionX - 0.5) *
      (w -
        scale * (Math.abs(cos) * source.width + Math.abs(sin) * source.height)),
    containY =
      (photo.positionY - 0.5) *
      (h -
        scale * (Math.abs(sin) * source.width + Math.abs(cos) * source.height));
  return {
    a,
    b,
    c,
    d,
    e:
      w / 2 +
      (photo.fit === 'contain' ? containX : cos * dx - sin * dy) -
      (a * source.width) / 2 -
      (c * source.height) / 2,
    f:
      h / 2 +
      (photo.fit === 'contain' ? containY : sin * dx + cos * dy) -
      (b * source.width) / 2 -
      (d * source.height) / 2,
    scale,
  };
}
export function collageWarnings(
  doc: CollageDocument,
  sources: CollageSource[],
): string[] {
  return doc.photos.flatMap((photo) => {
    const frame = doc.theme.frames.find((f) => f.id === photo.frameId),
      source = sources.find((s) => s.id === photo.assetId);
    if (!frame || !source) return [];
    const { scale } = collageImageTransform(photo, frame, doc.theme, source);
    return scale > 1
      ? [
          `${source.name} : agrandissement ×${scale.toFixed(2)}, environ ${Math.round(300 / scale)} ppp à 300 ppp${scale > 2 ? ' (définition très faible)' : ''}.`,
        ]
      : [];
  });
}
export function boundCollageFrame(
  frame: CollageFrame,
  theme: Pick<CollageTheme, 'width' | 'height'>,
): CollageFrame {
  const f = { ...frame },
    a = (f.rotation * Math.PI) / 180,
    ratio = theme.height / theme.width;
  f.width = Math.max(0.04, Math.min(0.96, f.width));
  f.height = Math.max(0.04, Math.min(0.96, f.height));
  let bw =
    Math.abs(Math.cos(a)) * f.width + Math.abs(Math.sin(a)) * f.height * ratio;
  let bh =
    (Math.abs(Math.sin(a)) * f.width) / ratio +
    Math.abs(Math.cos(a)) * f.height;
  const scale = Math.min(1, 0.98 / bw, 0.98 / bh);
  f.width *= scale;
  f.height *= scale;
  bw *= scale;
  bh *= scale;
  const cx = Math.max(bw / 2, Math.min(1 - bw / 2, f.x + f.width / 2)),
    cy = Math.max(bh / 2, Math.min(1 - bh / 2, f.y + f.height / 2));
  f.x = cx - f.width / 2;
  f.y = cy - f.height / 2;
  return f;
}
const xml = (v: string | number) =>
  String(v).replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[c]!,
  );
/** The exact SVG scene is used both by the web preview and the server renderer. */
export function collageSvg(
  doc: CollageDocument,
  sources: Array<CollageSource & { url: string }>,
  backgroundUrl?: string,
  stickers: Record<string, { path?: string; text?: string }> = {},
  neutral = false,
  idPrefix = '',
) {
  const t = doc.theme,
    W = t.width,
    H = t.height;
  const definitions: string[] = [],
    shapes: Array<{ z: number; svg: string }> = [];
  for (const f of t.frames) {
    const p = doc.photos.find((p) => p.frameId === f.id),
      source = sources.find((s) => s.id === p?.assetId);
    const x = f.x * W,
      y = f.y * H,
      w = f.width * W,
      h = f.height * H;
    definitions.push(
      `<clipPath id="clip-${xml(idPrefix + f.id)}"><rect width="${w}" height="${h}"/></clipPath>`,
    );
    const transform =
      source && p ? collageImageTransform(p, f, t, source) : undefined;
    const image =
      transform && source
        ? `<image href="${xml(source.url)}" width="${source.width}" height="${source.height}" transform="matrix(${transform.a} ${transform.b} ${transform.c} ${transform.d} ${transform.e} ${transform.f})"/>`
        : `<rect width="${w}" height="${h}" fill="#c5cbd0"/>`;
    const border = f.border ?? t.photoBorder;
    // A doubled, clipped stroke paints inward and leaves the layout gaps untouched.
    const outline =
      border && border.width > 0
        ? `<rect width="${w}" height="${h}" fill="none" stroke="${xml(border.color)}" stroke-width="${Math.min(border.width, w / 2, h / 2) * 2}"/>`
        : '';
    shapes.push({
      z: f.z,
      svg: `<g transform="rotate(${f.rotation} ${x + w / 2} ${y + h / 2})"><g transform="translate(${x} ${y})" clip-path="url(#clip-${xml(idPrefix + f.id)})">${image}${outline}</g></g>`,
    });
  }
  for (const l of t.layers) {
    const x = l.x * W,
      y = l.y * H,
      w = l.width * W,
      h = l.height * H,
      s = l.stickerId ? stickers[l.stickerId] : undefined;
    let body = '';
    if (l.type === 'sticker' && s?.path)
      body = `<svg width="${w}" height="${h}" viewBox="0 0 24 24"><path d="${xml(s.path)}" fill="${xml(l.color)}"/></svg>`;
    else {
      const text = l.type === 'sticker' ? s?.text || '' : l.text;
      const lines = text.split('\n'),
        anchor =
          l.align === 'center'
            ? 'middle'
            : l.align === 'right'
              ? 'end'
              : 'start';
      const tx = l.align === 'center' ? w / 2 : l.align === 'right' ? w : 0;
      body = `<text x="${tx}" fill="${xml(l.color)}" font-family="${xml(l.font)}" font-size="${l.size}" font-weight="${l.bold ? 700 : 400}" font-style="${l.italic ? 'italic' : 'normal'}" text-decoration="${l.underline ? 'underline' : 'none'}" text-anchor="${anchor}">${lines.map((line, i) => `<tspan x="${tx}" y="${l.size * (1 + i * 1.25)}">${xml(line)}</tspan>`).join('')}</text>`;
    }
    shapes.push({
      z: l.z,
      svg: `<g transform="rotate(${l.rotation} ${x + w / 2} ${y + h / 2})"><g transform="translate(${x} ${y})">${body}</g></g>`,
    });
  }
  const bg = backgroundUrl
    ? t.background.fit === 'repeat'
      ? `<defs><pattern id="${xml(idPrefix)}background" width=".3" height=".3" patternContentUnits="objectBoundingBox"><image href="${xml(backgroundUrl)}" width=".3" height=".3" preserveAspectRatio="xMidYMid slice"/></pattern></defs><rect width="100%" height="100%" fill="url(#${xml(idPrefix)}background)"/>`
      : `<image href="${xml(backgroundUrl)}" width="100%" height="100%" preserveAspectRatio="xMidYMid ${t.background.fit === 'contain' ? 'meet' : 'slice'}"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${neutral ? 'Aperçu du thème' : 'Collage photo'}"><defs>${definitions.join('')}</defs><rect width="100%" height="100%" fill="${xml(t.background.color)}"/>${bg}${shapes
    .sort((a, b) => a.z - b.z)
    .map((s) => s.svg)
    .join('')}</svg>`;
}
