<script lang="ts">
  import { ResizeBoundary, transformManager } from '#lib/managers/edit/transform-manager.svelte.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { getAltText } from '#lib/utils/thumbnail-util.ts';
  import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
  import { AssetMediaSize, straightenGeometry, type AssetResponseDto } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { photoBase, drawPhotoAdjustments } from '#lib/utils/photo-canvas.ts';
  import { isNeutralPhotoAdjustments } from '@immich/sdk';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  interface Props {
    asset: AssetResponseDto;
  }

  let { asset }: Props = $props();

  // viewBox 0 0 24 24 is assumed. Without rotation this icon is top-left.
  const cornerIcon = 'M 12 24 L 12 12 L 24 12';

  let canvasContainer = $state<HTMLElement | null>(null);

  let imageSrc = $derived(
    getAssetMediaUrl({ id: asset.id, cacheKey: asset.thumbhash, edited: false, size: AssetMediaSize.Preview }),
  );

  let imageTransform = $derived.by(() => {
    const transforms: string[] = [];

    if (transformManager.mirrorHorizontal) {
      transforms.push('scaleX(-1)');
    }
    if (transformManager.mirrorVertical) {
      transforms.push('scaleY(-1)');
    }

    const geometry = straightenGeometry(
      transformManager.originalImageSize.width,
      transformManager.originalImageSize.height,
      transformManager.straightenAngle,
    );
    transforms.push(`scale(${geometry.scaleX}, ${geometry.scaleY}) rotate(${transformManager.straightenAngle}deg)`);
    return transforms.join(' ');
  });

  let adjustedCanvas = $state<HTMLCanvasElement>();
  let hasAdjustments = $derived(!isNeutralPhotoAdjustments(transformManager.previewAdjustments));
  let mirrorTransform = $derived(
    `scale(${transformManager.mirrorHorizontal ? -1 : 1}, ${transformManager.mirrorVertical ? -1 : 1})`,
  );
  $effect(() => {
    const settings = $state.snapshot(transformManager.previewAdjustments);
    const image = transformManager.imgElement;
    const ready = transformManager.isReady;
    const angle = transformManager.straightenAngle;
    const size = $state.snapshot(transformManager.originalImageSize);
    const target = adjustedCanvas;
    if (!hasAdjustments) {
      transformManager.previewError = false;
      return;
    }
    if (!ready || !image || !target) return;
    const frame = requestAnimationFrame(() => {
      try {
        drawPhotoAdjustments(target, photoBase(image, size, angle), settings);
        transformManager.previewError = false;
      } catch {
        transformManager.previewError = true;
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  const edges = [ResizeBoundary.Top, ResizeBoundary.Right, ResizeBoundary.Bottom, ResizeBoundary.Left];
  const corners = [
    ResizeBoundary.TopLeft,
    ResizeBoundary.TopRight,
    ResizeBoundary.BottomRight,
    ResizeBoundary.BottomLeft,
  ];
  function rotateBoundary(arr: ResizeBoundary[], input: ResizeBoundary, times: number) {
    return arr[(arr.indexOf(input) + times) % 4];
  }

  onMount(() => {
    transformManager.viewportEl = canvasContainer;
    const resizeObserver = new ResizeObserver(() => {
      transformManager.resizeCanvas();
    });

    resizeObserver.observe(canvasContainer!);

    return () => {
      resizeObserver.disconnect();
      transformManager.viewportEl = null;
    };
  });
</script>

<div class="relative flex size-full flex-col items-center justify-center p-8" bind:this={canvasContainer}>
  <div
    class="crop-area shrink-0 transition-transform motion-reduce:transition-none"
    class:invisible={transformManager.comparing}
    class:rotated={transformManager.normalizedRotation % 180 > 0}
    style:rotate={transformManager.imageRotation + 'deg'}
    style:width={transformManager.previewImageSize.width + 'px'}
    style:height={transformManager.previewImageSize.height + 'px'}
    bind:this={transformManager.cropAreaEl}
    aria-label="Crop area"
  >
    <div class="relative size-full overflow-hidden">
      <img
        draggable="false"
        src={imageSrc}
        alt={$getAltText(toTimelineAsset(asset))}
        class="h-full select-none"
        class:invisible={hasAdjustments}
        style:transform={imageTransform}
      />
      <div
        class="absolute inset-0 size-full"
        class:hidden={!hasAdjustments}
        role="img"
        aria-label={$getAltText(toTimelineAsset(asset))}
      >
        <canvas bind:this={adjustedCanvas} class="size-full" style:transform={mirrorTransform} aria-hidden="true"
        ></canvas>
      </div>
    </div>
    <div
      class={[
        'overlay pointer-events-none absolute top-0 size-full transition-colors motion-reduce:transition-none',
        transformManager.isInteracting ? 'bg-black/30' : 'bg-black/56',
      ]}
      bind:this={transformManager.overlayEl}
    ></div>
    <div class="crop-frame absolute border-2 border-white" bind:this={transformManager.cropFrame}>
      <button
        type="button"
        aria-label={$t('editor_move_crop')}
        onkeydown={(event) => transformManager.handleCropKey(event, ResizeBoundary.None)}
        class={[
          'grid size-full cursor-move',
          transformManager.grid === 'none' ? 'grid-hidden' : '',
          transformManager.grid === 'fine' ? 'grid-fine' : '',
        ]}
        onpointerdown={(e) => transformManager.handlePointerDownOn(e, ResizeBoundary.None)}
      ></button>

      {#each edges as edge (edge)}
        {const rotatedEdge = $derived(rotateBoundary(edges, edge, transformManager.normalizedRotation / 90))}
        <button
          class={['absolute', edge]}
          style={`${edge}: -10px`}
          onpointerdown={(e) => transformManager.handlePointerDownOn(e, edge)}
          onkeydown={(event) => transformManager.handleCropKey(event, edge)}
          type="button"
          aria-label={$t('editor_handle_edge', { values: { edge: rotatedEdge } })}
        ></button>
      {/each}

      {#each corners as corner (corner)}
        {const rotatedCorner = $derived(rotateBoundary(corners, corner, transformManager.normalizedRotation / 90))}
        <button
          class={['corner', corner]}
          onpointerdown={(e) => transformManager.handlePointerDownOn(e, corner)}
          onkeydown={(event) => transformManager.handleCropKey(event, corner)}
          type="button"
          aria-label={$t('editor_handle_corner', { values: { corner: rotatedCorner.replace('-', '_') } })}
        >
          <Icon icon={cornerIcon} size="30" strokeWidth={4} strokeColor="white" color="transparent" />
        </button>
      {/each}
    </div>
  </div>
  {#if transformManager.comparing}
    <div class="pointer-events-none absolute inset-8 flex items-center justify-center">
      <img src={imageSrc} alt={$t('editor_original_preview')} class="size-full object-contain" />
    </div>
  {/if}
</div>

<style>
  .crop-frame.transition {
    transition: all 0.15s ease;
  }

  .crop-area {
    position: relative;
    touch-action: none;
  }

  .grid {
    --color: white;
    --shadow: #00000057;
    background-image:
      linear-gradient(var(--color) 1px, transparent 0), linear-gradient(90deg, var(--color) 1px, transparent 0),
      linear-gradient(var(--shadow) 3px, transparent 0), linear-gradient(90deg, var(--shadow) 3px, transparent 0);
    background-size: calc(100% / 3) calc(100% / 3);
  }

  .grid.grid-fine {
    background-size: calc(100% / 9) calc(100% / 9);
  }
  .grid.grid-hidden {
    background-image: none;
  }

  .left,
  .right {
    top: 0;
    width: 20px;
    height: 100%;
    cursor: ew-resize;
  }

  .top,
  .bottom {
    width: 100%;
    height: 20px;
    cursor: ns-resize;
  }

  .corner {
    position: absolute;
    --offset: -15px;
  }

  .top-left {
    top: var(--offset);
    left: var(--offset);
    cursor: nwse-resize;
  }

  .top-right {
    top: var(--offset);
    right: var(--offset);
    cursor: nesw-resize;
    rotate: 90deg;
  }

  .bottom-right {
    bottom: var(--offset);
    right: var(--offset);
    cursor: nwse-resize;
    rotate: 180deg;
  }

  .bottom-left {
    bottom: var(--offset);
    left: var(--offset);
    cursor: nesw-resize;
    rotate: 270deg;
  }

  .crop-area.rotated {
    .left,
    .right {
      cursor: ns-resize;
    }
    .top,
    .bottom {
      cursor: ew-resize;
    }
    .top-left,
    .bottom-right {
      cursor: nesw-resize;
    }
    .top-right,
    .bottom-left {
      cursor: nwse-resize;
    }
  }
</style>
