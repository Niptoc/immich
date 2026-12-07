<script lang="ts">
  import {
    boundCollageFrame,
    collageImageTransform,
    collageStickers,
    collageSvg,
    type CollageDocument,
    type CollageFrame,
    type CollageSource,
  } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { mdiDelete, mdiResizeBottomRight, mdiRotateRight } from '@mdi/js';
  import { t } from 'svelte-i18n';

  let {
    doc = $bindable(),
    selected = $bindable(''),
    selectedLayer = $bindable(''),
    editingTheme,
    mode,
    sources,
    backgroundUrl,
    onCommit,
    onSelectLayer,
    onRemovePhoto,
    disabled = false,
  }: {
    doc: CollageDocument;
    selected?: string;
    selectedLayer?: string;
    editingTheme: boolean;
    mode: 'swap' | 'crop';
    sources: Array<CollageSource & { url: string }>;
    backgroundUrl?: string;
    onCommit: (before: CollageDocument) => void;
    onSelectLayer: (type: 'text' | 'sticker') => void;
    onRemovePhoto: (assetId: string) => void;
    disabled?: boolean;
  } = $props();
  let board: HTMLDivElement;
  const stickers = Object.fromEntries(collageStickers.map((s) => [s.id, s]));
  const svg = $derived(collageSvg(doc, sources, backgroundUrl, stickers));
  const frame = $derived(doc.theme.frames.find((f) => f.id === selected));
  const photo = $derived(doc.photos.find((p) => p.frameId === selected));
  function pauseAdaptation() {
    doc.theme.adaptation = {
      enabled: false,
      layout: doc.theme.adaptation?.layout ?? (doc.theme.layout === 'free' ? 'grid' : doc.theme.layout),
    };
  }
  const geometry = (f: Pick<CollageFrame, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'z'>) =>
    `left:${f.x * 100}%;top:${f.y * 100}%;width:${f.width * 100}%;height:${f.height * 100}%;transform:rotate(${f.rotation}deg);z-index:${f.z + 1}`;
  // eslint-disable-next-line unicorn/no-unnecessary-parameters
  function point(f: CollageFrame, rotate: boolean) {
    const a = (f.rotation * Math.PI) / 180,
      ratio = doc.theme.height / doc.theme.width,
      size = rotate ? 0 : f.width / 2;
    const dy = rotate ? -f.height / 2 : f.height / 2;
    const x = f.x + f.width / 2 + Math.cos(a) * size - Math.sin(a) * dy * ratio;
    const y = f.y + f.height / 2 + (Math.sin(a) * size) / ratio + Math.cos(a) * dy;
    return `left:clamp(14px, ${x * 100}%, calc(100% - 14px));top:clamp(14px, ${y * 100}%, calc(100% - 14px))`;
  }
  function pan(frame: CollageFrame, dx: number, dy: number, old: CollageDocument) {
    const p = doc.photos.find((p) => p.frameId === frame.id),
      initial = old.photos.find((p) => p.frameId === frame.id);
    const source = sources.find((s) => s.id === p?.assetId);
    if (!p || !initial || !source) return;
    const c = Math.cos((frame.rotation * Math.PI) / 180),
      s = Math.sin((frame.rotation * Math.PI) / 180),
      lx = dx * c + dy * s,
      ly = -dx * s + dy * c;
    const a = (initial.rotation * Math.PI) / 180,
      pc = Math.cos(a),
      ps = Math.sin(a),
      scale = collageImageTransform(initial, frame, doc.theme, source).scale;
    const w = frame.width * doc.theme.width,
      h = frame.height * doc.theme.height;
    if (initial.fit === 'contain') {
      const rx = w - scale * (Math.abs(pc) * source.width + Math.abs(ps) * source.height),
        ry = h - scale * (Math.abs(ps) * source.width + Math.abs(pc) * source.height);
      p.positionX = Math.abs(rx) > 1e-7 ? Math.max(0, Math.min(1, initial.positionX + lx / rx)) : initial.positionX;
      p.positionY = Math.abs(ry) > 1e-7 ? Math.max(0, Math.min(1, initial.positionY + ly / ry)) : initial.positionY;
      return;
    }
    const fx = source.width * scale - Math.abs(pc) * w - Math.abs(ps) * h,
      fy = source.height * scale - Math.abs(ps) * w - Math.abs(pc) * h;
    p.positionX =
      fx > 1e-7 ? Math.max(0, Math.min(1, initial.positionX - (lx * pc + ly * ps) / fx)) : initial.positionX;
    p.positionY =
      fy > 1e-7 ? Math.max(0, Math.min(1, initial.positionY - (-lx * ps + ly * pc) / fy)) : initial.positionY;
  }
  function gesture(e: PointerEvent, id: string, kind: 'move' | 'resize' | 'rotate' | 'layer') {
    if (disabled || (kind !== 'move' && kind !== 'layer' && !editingTheme)) return;
    e.preventDefault();
    const target = e.currentTarget as HTMLElement,
      before = structuredClone($state.snapshot(doc)),
      rect = board.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY },
      initial = before.theme.frames.find((f) => f.id === id),
      originalLayer = before.theme.layers.find((l) => l.id === id);
    if (kind === 'layer') {
      selectedLayer = id;
      onSelectLayer(originalLayer!.type);
    } else {
      selected = id;
      selectedLayer = '';
    }
    const f = initial,
      cx = f ? (f.x + f.width / 2) * rect.width : 0,
      cy = f ? (f.y + f.height / 2) * rect.height : 0;
    const a = ((f?.rotation ?? 0) * Math.PI) / 180,
      c = Math.cos(a),
      s = Math.sin(a),
      startAngle = Math.atan2(e.clientY - rect.top - cy, e.clientX - rect.left - cx);
    const fixed = f
      ? {
          x: cx - (c * f.width * rect.width) / 2 + (s * f.height * rect.height) / 2,
          y: cy - (s * f.width * rect.width) / 2 - (c * f.height * rect.height) / 2,
        }
      : { x: 0, y: 0 };
    let moved = false;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x,
        dy = ev.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      if (kind === 'layer') {
        const l = doc.theme.layers.find((l) => l.id === id)!;
        l.x = Math.max(0, Math.min(1 - l.width, originalLayer!.x + dx / rect.width));
        l.y = Math.max(0, Math.min(1 - l.height, originalLayer!.y + dy / rect.height));
        return;
      }
      if (!editingTheme) {
        if (mode === 'crop')
          pan(f!, (dx / rect.width) * doc.theme.width, (dy / rect.height) * doc.theme.height, before);
        return;
      }
      const current = doc.theme.frames.find((f) => f.id === id)!;
      switch (kind) {
        case 'move': {
          current.x = f!.x + dx / rect.width;
          current.y = f!.y + dy / rect.height;

          break;
        }
        case 'rotate': {
          current.rotation =
            ((f!.rotation +
              ((Math.atan2(ev.clientY - rect.top - cy, ev.clientX - rect.left - cx) - startAngle) * 180) / Math.PI +
              540) %
              360) -
            180;

          break;
        }
        case 'resize': {
          const rx = ev.clientX - rect.left - fixed.x,
            ry = ev.clientY - rect.top - fixed.y;
          current.width = Math.max(0.04, (rx * c + ry * s) / rect.width);
          current.height = Math.max(0.04, (-rx * s + ry * c) / rect.height);
          current.x =
            (fixed.x + (c * current.width * rect.width) / 2 - (s * current.height * rect.height) / 2) / rect.width -
            current.width / 2;
          current.y =
            (fixed.y + (s * current.width * rect.width) / 2 + (c * current.height * rect.height) / 2) / rect.height -
            current.height / 2;

          break;
        }
        // No default
      }
      Object.assign(current, boundCollageFrame(current, doc.theme));
      pauseAdaptation();
      doc.theme.layout = 'free';
    };
    const cleanup = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', cancel);
    };
    const end = (ev: PointerEvent) => {
      cleanup();
      if (moved && !editingTheme && kind === 'move' && mode === 'swap') {
        target.style.pointerEvents = 'none';
        const dest = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-collage-frame]')
          ?.dataset.collageFrame;
        target.style.pointerEvents = '';
        if (dest && dest !== id) {
          const first = doc.photos.find((p) => p.frameId === id),
            other = doc.photos.find((p) => p.frameId === dest);
          if (first && other) {
            const destination = other.frameId;
            other.frameId = first.frameId;
            first.frameId = destination;
          }
        }
      }
      if (moved) onCommit(before);
    };
    const cancel = () => {
      cleanup();
      doc = before;
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', cancel);
  }
  function key(e: KeyboardEvent, id: string) {
    if (disabled || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    if (!editingTheme && mode !== 'crop') return;
    e.preventDefault();
    selected = id;
    selectedLayer = '';
    const before = structuredClone($state.snapshot(doc)),
      f = doc.theme.frames.find((f) => f.id === id)!;
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0,
      dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (editingTheme) {
      Object.assign(f, boundCollageFrame({ ...f, x: f.x + dx * 0.005, y: f.y + dy * 0.005 }, doc.theme));
      pauseAdaptation();
      doc.theme.layout = 'free';
    } else pan(f, dx * 10, dy * 10, before);
    onCommit(before);
  }
</script>

<div
  class="board"
  bind:this={board}
  style={`aspect-ratio:${doc.theme.width}/${doc.theme.height};--ratio:${doc.theme.width / doc.theme.height}`}
  role="group"
  aria-label={$t('photo_collage.preview')}
>
  <!-- SVG is generated by collageSvg, which XML-escapes text and all string attributes; imported SVG is never accepted. -->
  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
  <div class="scene" aria-hidden="true">{@html svg}</div>
  {#each doc.theme.frames as f (f.id)}
    <button
      type="button"
      class="frame"
      class:chosen={selected === f.id && !selectedLayer}
      class:editing={editingTheme}
      data-collage-frame={f.id}
      style={geometry(f)}
      {disabled}
      aria-label={`${$t('photo_collage.frame')} ${doc.theme.frames.indexOf(f) + 1}`}
      onpointerdown={(e) => gesture(e, f.id, 'move')}
      onclick={() => {
        selected = f.id;
        selectedLayer = '';
      }}
      onkeydown={(e) => key(e, f.id)}
    >
      <span class="number">{doc.theme.frames.indexOf(f) + 1}</span>
    </button>
  {/each}
  {#each doc.theme.layers as l (l.id)}
    <button
      type="button"
      class="frame layer"
      class:chosen={selectedLayer === l.id}
      style={geometry(l)}
      {disabled}
      aria-label={l.type === 'text' ? l.text : $t('photo_collage.sticker')}
      onpointerdown={(e) => gesture(e, l.id, 'layer')}
      onclick={() => {
        selectedLayer = l.id;
        onSelectLayer(l.type);
      }}
    ></button>
  {/each}
  {#if editingTheme && frame && !selectedLayer}
    <button
      type="button"
      class="handle round"
      style={point(frame, true)}
      aria-label={$t('photo_collage.rotate_frame')}
      onpointerdown={(e) => gesture(e, frame.id, 'rotate')}
      {disabled}><Icon icon={mdiRotateRight} size="18" /></button
    >
    <button
      type="button"
      class="handle"
      style={point(frame, false)}
      aria-label={$t('photo_collage.resize_frame')}
      onpointerdown={(e) => gesture(e, frame.id, 'resize')}
      {disabled}><Icon icon={mdiResizeBottomRight} size="18" /></button
    >
  {/if}
  {#if !editingTheme && frame && photo && !selectedLayer}
    <button
      type="button"
      class="handle round"
      style={point(frame, true)}
      aria-label={$t('photo_collage.remove_source')}
      onclick={() => onRemovePhoto(photo!.assetId)}
      {disabled}><Icon icon={mdiDelete} size="18" /></button
    >
  {/if}
</div>

<style>
  .board {
    width: min(100%, 700px, calc(48vh * var(--ratio)));
    margin-inline: auto;
    position: relative;
    overflow: hidden;
    isolation: isolate;
    touch-action: none;
  }
  .scene {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .scene :global(svg) {
    width: 100%;
    height: 100%;
  }
  .frame {
    position: absolute;
    background: transparent;
    border: 1px solid transparent;
    transform-origin: center;
    touch-action: none;
  }
  .frame.editing {
    border: 1px dashed rgb(var(--immich-primary) / 0.45);
    cursor: move;
  }
  .frame.chosen {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .number {
    position: absolute;
    top: 5px;
    left: 5px;
    background: #fff;
    color: #25262a;
    font-size: 11px;
    border-radius: 3px;
    padding: 0 5px;
  }
  .layer {
    border: 1px dashed transparent;
    cursor: move;
  }
  .handle {
    position: absolute;
    transform: translate(-50%, -50%);
    z-index: 1002;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 1px solid var(--accent);
    border-radius: 4px;
    background: var(--panel);
    color: var(--accent);
    touch-action: none;
    cursor: nwse-resize;
  }
  .round {
    border-radius: 50%;
    cursor: grab;
  }
</style>
