<script lang="ts">
  import { transformManager } from '#lib/managers/edit/transform-manager.svelte.ts';
  import { drawPhotoAdjustments, photoBase, photoVisibleRegion } from '#lib/utils/photo-canvas.ts';
  import type { PhotoFilter } from '@immich/sdk';

  let { filter, label }: { filter: PhotoFilter; label: string } = $props();
  let canvas = $state<HTMLCanvasElement>();
  $effect(() => {
    const image = transformManager.imgElement;
    const ready = transformManager.isReady;
    const size = $state.snapshot(transformManager.originalImageSize);
    const angle = transformManager.straightenAngle;
    const crop = transformManager.getNormalizedCrop();
    const rotation = transformManager.normalizedRotation;
    const horizontal = transformManager.mirrorHorizontal,
      vertical = transformManager.mirrorVertical;
    const settings = { ...$state.snapshot(transformManager.adjustments), filter, intensity: 100 };
    const target = canvas;
    if (!image || !ready || !target) return;
    const frame = requestAnimationFrame(() => {
      try {
        const base = photoBase(image, size, angle);
        const visible = photoVisibleRegion(base, crop, rotation, horizontal, vertical, 160);
        drawPhotoAdjustments(target, visible, settings);
      } catch {
        transformManager.previewError = true;
      }
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<canvas bind:this={canvas} aria-hidden="true" class="h-20 w-full rounded-sm bg-black object-contain">{label}</canvas>
