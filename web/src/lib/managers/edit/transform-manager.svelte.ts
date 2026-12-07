import { type EditActions, type EditToolManager } from '#lib/managers/edit/edit-manager.svelte.ts';
import { getAssetMediaUrl } from '#lib/utils.ts';
import { getDimensions } from '#lib/utils/asset-utils.ts';
import { normalizeTransformEdits } from '#lib/utils/editor.ts';
import { handleError } from '#lib/utils/handle-error.ts';
import { photoBase, photoContext, photoVisibleRegion } from '#lib/utils/photo-canvas.ts';
import {
  AssetEditAction,
  AssetMediaSize,
  MirrorAxis,
  PHOTO_COLOR_KEYS,
  PHOTO_LIGHT_KEYS,
  PHOTO_RETOUCH_PREVIEW_EDGE,
  PhotoEditHistory,
  defaultPhotoAdjustments,
  hasPhotoAdjustments,
  suggestPhotoLight,
  suggestPhotoRetouch,
  type AssetResponseDto,
  type CropParameters,
  type PhotoAdjustmentKey,
  type PhotoAdjustments,
  type PhotoFilter,
  type PhotoRetouchScene,
  type PhotoRetouchSettings,
  type RotateParameters,
} from '@immich/sdk';
import { clamp } from 'lodash-es';
import { tick } from 'svelte';

type Region = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type ImageDimensions = {
  width: number;
  height: number;
};

type RegionConvertParams = {
  region: Region;
  from: ImageDimensions;
  to: ImageDimensions;
};

export enum ResizeBoundary {
  None = 'none',
  TopLeft = 'top-left',
  TopRight = 'top-right',
  BottomLeft = 'bottom-left',
  BottomRight = 'bottom-right',
  Left = 'left',
  Right = 'right',
  Top = 'top',
  Bottom = 'bottom',
}

type TransformSnapshot = {
  adjustments: PhotoAdjustments;
  rotation: number;
  straighten: number;
  horizontal: boolean;
  vertical: boolean;
  aspectRatio: string;
  region: Region;
};

export class TransformManager implements EditToolManager {
  adjustments = $state<PhotoAdjustments>(defaultPhotoAdjustments());
  isAutoEnhancing = $state(false);
  previewError = $state(false);
  private autoRequest = 0;
  private retouchRequest?: AbortController;
  private retouchDraft = $state<{ fingerprint: string; scene: PhotoRetouchScene; settings: PhotoRetouchSettings }>();
  retouchStatus = $state<'idle' | 'loading' | 'unavailable' | 'uncertain' | 'busy'>('idle');
  retouchIntensity = $state(100);
  retouchBefore = $state(false);

  retouchSuggestion = $derived.by(() => {
    const draft = this.retouchDraft;
    return draft && draft.fingerprint === this.retouchFingerprint() ? draft.settings : undefined;
  });
  retouchScene = $derived(this.retouchSuggestion ? this.retouchDraft?.scene : undefined);
  previewAdjustments = $derived.by(() => {
    const suggestion = this.retouchSuggestion;
    if (!suggestion || this.retouchBefore) return this.adjustments;
    const settings = { ...this.adjustments };
    for (const key of [...PHOTO_LIGHT_KEYS, ...PHOTO_COLOR_KEYS]) {
      const target = suggestion[key];
      if (!Number.isFinite(target)) continue;
      settings[key] = Math.round(settings[key] + (target - settings[key]) * (this.retouchIntensity / 100));
    }
    return settings;
  });

  private retouchFingerprint() {
    return JSON.stringify([this.imgElement?.src, this.snapshot()]);
  }

  dismissRetouch() {
    this.retouchRequest?.abort();
    this.retouchRequest = undefined;
    this.retouchDraft = undefined;
    this.retouchStatus = 'idle';
    this.retouchBefore = false;
  }

  async requestRetouch(assetId: string) {
    if (this.isSaving || this.isAutoEnhancing || !this.isReady || !this.imgElement || this.retouchRequest) return;
    this.dismissRetouch();
    const request = new AbortController();
    this.retouchRequest = request;
    this.retouchStatus = 'loading';
    const fingerprint = this.retouchFingerprint();
    try {
      const base = photoBase(this.imgElement, this.originalImageSize, this.straightenAngle);
      const crop = photoVisibleRegion(
        base,
        this.getNormalizedCrop(),
        this.normalizedRotation,
        this.mirrorHorizontal,
        this.mirrorVertical,
        PHOTO_RETOUCH_PREVIEW_EDGE,
      );
      const preview = crop.toDataURL('image/png').slice('data:image/png;base64,'.length);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
      const result = await suggestPhotoRetouch(assetId, preview, signal);
      if (request.signal.aborted || this.isSaving || fingerprint !== this.retouchFingerprint()) return;
      if (result.status !== 'ready') {
        this.retouchStatus = result.status;
        return;
      }
      this.retouchIntensity = 100;
      this.retouchDraft = { fingerprint, scene: result.scene, settings: result.settings };
    } catch {
      if (!request.signal.aborted && fingerprint === this.retouchFingerprint()) this.retouchStatus = 'unavailable';
    } finally {
      if (this.retouchRequest === request) {
        this.retouchRequest = undefined;
        if (this.retouchStatus === 'loading') this.retouchStatus = 'idle';
      }
    }
  }

  setRetouchIntensity(value: number) {
    if (Number.isFinite(value)) this.retouchIntensity = Math.round(clamp(value, 0, 100));
  }

  applyRetouch() {
    if (!this.retouchSuggestion || this.isSaving) return;
    this.retouchBefore = false;
    const settings = { ...this.previewAdjustments };
    this.dismissRetouch();
    this.commitGesture();
    this.adjustments = settings;
    this.commitGesture();
  }

  setAdjustment(key: PhotoAdjustmentKey, value: number) {
    if (this.isSaving || !Number.isFinite(value)) return;
    this.adjustments[key] = Math.round(clamp(value, -100, 100));
  }

  setFilter(filter: PhotoFilter) {
    if (this.isSaving) return;
    this.commitGesture();
    this.adjustments.filter = filter;
    this.commitGesture();
  }

  setFilterIntensity(value: number) {
    if (!this.isSaving && Number.isFinite(value)) this.adjustments.intensity = Math.round(clamp(value, 0, 100));
  }

  resetAdjustments(group: 'light' | 'color' | PhotoAdjustmentKey) {
    if (this.isSaving) return;
    this.autoRequest++;
    this.isAutoEnhancing = false;
    this.commitGesture();
    const keys = group === 'light' ? PHOTO_LIGHT_KEYS : group === 'color' ? PHOTO_COLOR_KEYS : [group];
    for (const key of keys) this.adjustments[key] = 0;
    this.commitGesture();
  }

  getNormalizedCrop() {
    const crop = this.applyMirrorToCoords(this.getRegionInPreviewCoords(this.region), this.cropImageSize);
    return {
      x: crop.x / this.cropImageSize.width,
      y: crop.y / this.cropImageSize.height,
      width: crop.width / this.cropImageSize.width,
      height: crop.height / this.cropImageSize.height,
    };
  }

  async autoEnhance(analyse?: () => Promise<Uint8ClampedArray>) {
    if (this.isSaving || !this.isReady || this.isAutoEnhancing || !this.imgElement) return false;
    this.dismissRetouch();
    const request = ++this.autoRequest;
    const fingerprint = JSON.stringify(this.snapshot()) + this.imgElement.src;
    this.commitGesture();
    this.isAutoEnhancing = true;
    try {
      // Let the progress label render before analysing a bounded image.
      await tick();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const pixels = analyse
        ? await analyse()
        : (() => {
            const base = photoBase(this.imgElement!, this.originalImageSize, this.straightenAngle);
            const visible = photoVisibleRegion(base, this.getNormalizedCrop(), 0, false, false, 256);
            return photoContext(visible).getImageData(0, 0, visible.width, visible.height).data;
          })();
      if (
        request !== this.autoRequest ||
        this.isSaving ||
        !this.imgElement ||
        fingerprint !== JSON.stringify(this.snapshot()) + this.imgElement.src
      )
        return false;
      Object.assign(this.adjustments, suggestPhotoLight(pixels));
      this.commitGesture();
      return true;
    } catch {
      if (request === this.autoRequest) this.previewError = true;
      return false;
    } finally {
      if (request === this.autoRequest) this.isAutoEnhancing = false;
    }
  }

  canReset: boolean = $derived.by(() => this.checkEdits());
  private baseline = $state('');
  hasChanges = $derived(this.baseline !== '' && JSON.stringify(this.getEdits()) !== this.baseline);
  straightenAngle = $state(0);
  grid = $state<'none' | 'thirds' | 'fine'>('thirds');
  comparing = $state(false);
  private history = new PhotoEditHistory<TransformSnapshot>();
  canUndo = $state(false);
  canRedo = $state(false);

  private syncHistory() {
    this.canUndo = this.history.canUndo;
    this.canRedo = this.history.canRedo;
  }
  private initializing = false;
  isReady = $state(false);
  isSaving = $state(false);
  private readonly pointerMove = (event: PointerEvent) => this.handleMouseMove(event);
  private readonly pointerUp = () => this.handleMouseUp();

  private snapshot(): TransformSnapshot {
    const normalize = (value: number, size: number) => Math.round((value / Math.max(size, 1)) * 1e8) / 1e8;
    return {
      adjustments: $state.snapshot(this.adjustments),
      rotation: this.imageRotation,
      straighten: this.straightenAngle,
      horizontal: this.mirrorHorizontal,
      vertical: this.mirrorVertical,
      aspectRatio: this.cropAspectRatio,
      region: {
        x: normalize(this.region.x, this.previewImageSize.width),
        y: normalize(this.region.y, this.previewImageSize.height),
        width: normalize(this.region.width, this.previewImageSize.width),
        height: normalize(this.region.height, this.previewImageSize.height),
      },
    };
  }

  commitGesture() {
    if (this.initializing) return;
    this.history.push(this.snapshot());
    this.syncHistory();
  }

  private async restore(snapshot: TransformSnapshot | undefined) {
    if (!snapshot) return;
    this.autoRequest++;
    this.isAutoEnhancing = false;
    this.adjustments = structuredClone(snapshot.adjustments);
    this.imageRotation = snapshot.rotation;
    this.straightenAngle = snapshot.straighten;
    this.mirrorHorizontal = snapshot.horizontal;
    this.mirrorVertical = snapshot.vertical;
    this.cropAspectRatio = snapshot.aspectRatio;
    await tick();
    this.resizeCanvas();
    this.region = {
      x: snapshot.region.x * this.previewImageSize.width,
      y: snapshot.region.y * this.previewImageSize.height,
      width: snapshot.region.width * this.previewImageSize.width,
      height: snapshot.region.height * this.previewImageSize.height,
    };
    this.draw();
    this.syncHistory();
  }

  async undo() {
    if (this.isSaving) return;
    this.dismissRetouch();
    this.commitGesture();
    await this.restore(this.history.undo());
  }
  async redo() {
    if (this.isSaving) return;
    this.dismissRetouch();
    await this.restore(this.history.redo());
  }

  setStraighten(value: number) {
    if (this.isSaving) return;
    if (!Number.isFinite(value)) return;
    this.straightenAngle = Math.round(clamp(value, -45, 45) * 10) / 10;
  }

  async resetSetting(setting: 'straighten' | 'orientation' | 'mirrors' | 'crop') {
    if (this.isSaving) return;
    this.autoRequest++;
    this.isAutoEnhancing = false;
    this.commitGesture();
    switch (setting) {
      case 'straighten': {
        this.straightenAngle = 0;
        break;
      }
      case 'orientation': {
        this.imageRotation = 0;
        await tick();
        this.resizeCanvas();

        break;
      }
      case 'mirrors': {
        this.mirrorHorizontal = false;
        this.mirrorVertical = false;

        break;
      }
      case 'crop': {
        {
          this.resetCrop();
          // No default
        }
        break;
      }
    }
    this.commitGesture();
  }

  isInteracting = $state(false);
  isDragging = $state(false);
  animationFrame = $state<ReturnType<typeof requestAnimationFrame> | null>(null);
  dragAnchor = $state({ x: 0, y: 0 });
  resizeSide = $state(ResizeBoundary.None);
  imgElement = $state<HTMLImageElement | null>(null);
  cropAreaEl = $state<HTMLElement | null>(null);
  viewportEl = $state<HTMLElement | null>(null);
  overlayEl = $state<HTMLElement | null>(null);
  cropFrame = $state<HTMLElement | null>(null);
  cropImageSize = $state<ImageDimensions>({ width: 1000, height: 1000 });
  cropImageScale = $state(1);
  cropAspectRatio = $state('free');
  originalImageSize = $state<ImageDimensions>({ width: 1000, height: 1000 });
  region = $state({ x: 0, y: 0, width: 100, height: 100 });
  previewImageSize = $derived({
    width: this.cropImageSize.width * this.cropImageScale,
    height: this.cropImageSize.height * this.cropImageScale,
  });

  imageRotation = $state(0);
  mirrorHorizontal = $state(false);
  mirrorVertical = $state(false);
  normalizedRotation = $derived.by(() => {
    const newAngle = this.imageRotation % 360;
    return newAngle < 0 ? newAngle + 360 : newAngle;
  });

  edits = $derived.by(() => this.getEdits());

  setAspectRatio(aspectRatio: string) {
    if (this.isSaving) return;
    this.cropAspectRatio = aspectRatio;

    if (!this.imgElement || !this.cropAreaEl) {
      return;
    }

    const newCrop = this.recalculateCrop(aspectRatio);
    if (newCrop) {
      this.region = newCrop;
      this.draw();
      this.commitGesture();
    }
  }

  checkEdits() {
    return (
      Math.abs(this.previewImageSize.width - this.region.width) > 2 ||
      Math.abs(this.previewImageSize.height - this.region.height) > 2 ||
      this.mirrorHorizontal ||
      this.mirrorVertical ||
      this.straightenAngle !== 0 ||
      hasPhotoAdjustments(this.adjustments) ||
      this.normalizedRotation !== 0
    );
  }

  checkCropEdits() {
    return (
      Math.abs(this.previewImageSize.width - this.region.width) > 2 ||
      Math.abs(this.previewImageSize.height - this.region.height) > 2
    );
  }

  getEdits(): EditActions {
    const edits: EditActions = [];

    if (this.checkCropEdits()) {
      // Convert from display coordinates to loaded preview image coordinates
      let cropRegion = this.getRegionInPreviewCoords(this.region);

      // Transform crop coordinates to account for mirroring
      // The preview shows the mirrored image, but crop is applied before mirror on the server
      // So we need to "unmirror" the crop coordinates
      cropRegion = this.applyMirrorToCoords(cropRegion, this.cropImageSize);

      // Convert from preview image coordinates to original image coordinates
      cropRegion = this.convertRegion({
        region: cropRegion,
        from: this.cropImageSize,
        to: this.originalImageSize,
      });

      // Constrain to original image bounds (fixes possible rounding errors)
      cropRegion = this.constrainToBounds(cropRegion, this.originalImageSize);

      edits.push({
        action: AssetEditAction.Crop,
        parameters: cropRegion,
      });
    }

    // Mirror edits come before rotate in array so that compose applies rotate first, then mirror
    // This matches CSS where parent has rotate and child img has mirror transforms
    if (this.mirrorHorizontal) {
      edits.push({
        action: AssetEditAction.Mirror,
        parameters: {
          axis: MirrorAxis.Horizontal,
        },
      });
    }

    if (this.mirrorVertical) {
      edits.push({
        action: AssetEditAction.Mirror,
        parameters: {
          axis: MirrorAxis.Vertical,
        },
      });
    }

    if (this.normalizedRotation !== 0) {
      edits.push({
        action: AssetEditAction.Rotate,
        parameters: {
          angle: this.normalizedRotation,
        },
      });
    }

    if (this.straightenAngle !== 0) {
      edits.push({ action: AssetEditAction.Straighten, parameters: { angle: this.straightenAngle } });
    }
    if (hasPhotoAdjustments(this.adjustments)) {
      edits.push({ action: AssetEditAction.Adjust, parameters: $state.snapshot(this.adjustments) });
    }
    return edits;
  }

  async resetAllChanges() {
    if (this.isSaving) return;
    this.dismissRetouch();
    this.autoRequest++;
    this.isAutoEnhancing = false;
    this.commitGesture();
    this.adjustments = defaultPhotoAdjustments();
    this.imageRotation = 0;
    this.straightenAngle = 0;
    this.mirrorHorizontal = false;
    this.mirrorVertical = false;
    await tick();
    this.resizeCanvas();
    this.resetCrop();
    this.commitGesture();
  }

  async onActivate(asset: AssetResponseDto, edits: EditActions): Promise<void> {
    this.dismissRetouch();
    this.autoRequest++;
    this.isAutoEnhancing = false;
    this.initializing = true;
    this.isReady = false;
    this.adjustments = {
      ...defaultPhotoAdjustments(),
      ...(edits.find((edit) => edit.action === 'adjust')?.parameters as PhotoAdjustments | undefined),
    };
    const originalSize = getDimensions(asset.exifInfo!);
    this.originalImageSize = { width: originalSize.width ?? 0, height: originalSize.height ?? 0 };

    this.imgElement = new Image();

    const imageURL = getAssetMediaUrl({
      id: asset.id,
      cacheKey: asset.thumbhash,
      edited: false,
      size: AssetMediaSize.Preview,
    });

    this.imgElement.addEventListener('load', () => this.onImageLoad(edits), { once: true });
    this.imgElement.addEventListener('error', (error) => handleError(error, 'ErrorLoadingImage'), {
      passive: true,
    });

    addEventListener('pointermove', this.pointerMove, { passive: true });
    addEventListener('pointerup', this.pointerUp);
    addEventListener('pointercancel', this.pointerUp);

    const transformEdits = edits.filter((e) => e.action === 'rotate' || e.action === 'mirror');

    // Normalize rotation and mirror edits to single rotation and mirror state
    // This allows edits to be imported in any order and still produce correct state
    const normalizedTransformation = normalizeTransformEdits(transformEdits);
    this.straightenAngle =
      (edits.find((edit) => edit.action === 'straighten')?.parameters as RotateParameters | undefined)?.angle ?? 0;
    this.imageRotation = normalizedTransformation.rotation;
    this.mirrorHorizontal = normalizedTransformation.mirrorHorizontal;
    this.mirrorVertical = normalizedTransformation.mirrorVertical;

    this.imgElement.src = imageURL;
    await tick();
    this.resizeCanvas();
  }

  onDeactivate() {
    removeEventListener('pointermove', this.pointerMove);
    removeEventListener('pointerup', this.pointerUp);
    removeEventListener('pointercancel', this.pointerUp);
    this.imgElement?.removeAttribute('src');
    document.body.style.userSelect = '';

    this.reset();
  }

  reset() {
    this.dismissRetouch();
    this.autoRequest++;
    this.isAutoEnhancing = false;
    this.previewError = false;
    this.adjustments = defaultPhotoAdjustments();
    this.baseline = '';
    this.isReady = false;
    this.isSaving = false;
    this.initializing = false;
    this.straightenAngle = 0;
    this.comparing = false;
    this.history.reset(this.snapshot());
    this.syncHistory();
    this.isInteracting = false;
    this.animationFrame = null;
    this.dragAnchor = { x: 0, y: 0 };
    this.resizeSide = ResizeBoundary.None;
    this.imgElement = null;
    this.cropAreaEl = null;
    this.viewportEl = null;
    this.isDragging = false;
    this.overlayEl = null;
    this.imageRotation = 0;
    this.mirrorHorizontal = false;
    this.mirrorVertical = false;
    this.region = { x: 0, y: 0, width: 100, height: 100 };
    this.cropImageSize = { width: 1000, height: 1000 };
    this.originalImageSize = { width: 1000, height: 1000 };
    this.cropImageScale = 1;
    this.cropAspectRatio = 'free';
  }

  mirror(axis: 'horizontal' | 'vertical') {
    if (this.isSaving) return;
    this.commitGesture();

    if (this.imageRotation % 180 !== 0) {
      axis = axis === 'horizontal' ? 'vertical' : 'horizontal';
    }

    if (axis === 'horizontal') {
      this.mirrorHorizontal = !this.mirrorHorizontal;
    } else {
      this.mirrorVertical = !this.mirrorVertical;
    }
    this.commitGesture();
  }

  async rotate(angle: number) {
    if (this.isSaving) return;
    this.commitGesture();

    this.imageRotation += angle;
    await tick();
    this.onImageLoad();
    this.commitGesture();
  }

  recalculateCrop(aspectRatio: string = this.cropAspectRatio): Region {
    if (!this.cropAreaEl) {
      return this.region;
    }

    const canvasW = this.cropAreaEl.clientWidth;
    const canvasH = this.cropAreaEl.clientHeight;

    // Calculate new dimensions with aspect ratio
    const { newWidth: w, newHeight: h } = this.keepAspectRatio(this.region.width, this.region.height, aspectRatio);

    // Scale down if needed to fit in canvas
    let newWidth = w;
    let newHeight = h;

    if (w > canvasW) {
      newWidth = canvasW;
      newHeight = canvasW / (w / h);
    } else if (h > canvasH) {
      newHeight = canvasH;
      newWidth = canvasH * (w / h);
    }

    // Constrain position to keep crop area within canvas
    return {
      x: Math.max(0, Math.min(this.region.x, canvasW - newWidth)),
      y: Math.max(0, Math.min(this.region.y, canvasH - newHeight)),
      width: newWidth,
      height: newHeight,
    };
  }

  animateCropChange(to: Region, duration = 100) {
    if (!this.cropFrame) {
      return;
    }

    const from = this.region;
    const startTime = performance.now();
    const initialCrop = { ...from };

    const animate = (currentTime: number) => {
      const elapsedTime = currentTime - startTime;
      const progress = Math.min(elapsedTime / duration, 1);

      from.x = initialCrop.x + (to.x - initialCrop.x) * progress;
      from.y = initialCrop.y + (to.y - initialCrop.y) * progress;
      from.width = initialCrop.width + (to.width - initialCrop.width) * progress;
      from.height = initialCrop.height + (to.height - initialCrop.height) * progress;

      this.draw(from);

      if (progress < 1) {
        requestAnimationFrame(animate);
      }
    };

    requestAnimationFrame(animate);
  }

  keepAspectRatio(newWidth: number, newHeight: number, aspectRatio: string = this.cropAspectRatio) {
    const [widthRatio, heightRatio] = aspectRatio.split(':').map(Number);

    if (widthRatio && heightRatio) {
      const calculatedWidth = (newHeight * widthRatio) / heightRatio;
      return { newWidth: calculatedWidth, newHeight };
    }

    return { newWidth, newHeight };
  }

  adjustDimensions(
    newWidth: number,
    newHeight: number,
    aspectRatio: string,
    xLimit: number,
    yLimit: number,
    minSize: number,
  ) {
    if (aspectRatio === 'free') {
      return {
        newWidth: clamp(newWidth, minSize, xLimit),
        newHeight: clamp(newHeight, minSize, yLimit),
      };
    }

    let w = newWidth;
    let h = newHeight;

    const [ratioWidth, ratioHeight] = aspectRatio.split(':').map(Number);
    const aspectMultiplier = ratioWidth && ratioHeight ? ratioWidth / ratioHeight : w / h;

    h = w / aspectMultiplier;
    // When dragging a corner, use the biggest region that fits 'inside' the mouse location.
    if (h < newHeight) {
      h = newHeight;
      w = h * aspectMultiplier;
    }

    if (w > xLimit) {
      w = xLimit;
      h = w / aspectMultiplier;
    }
    if (h > yLimit) {
      h = yLimit;
      w = h * aspectMultiplier;
    }

    if (w < minSize) {
      w = minSize;
      h = w / aspectMultiplier;
    }
    if (h < minSize) {
      h = minSize;
      w = h * aspectMultiplier;
    }

    if (w / h !== aspectMultiplier) {
      if (w < minSize) {
        h = w / aspectMultiplier;
      }
      if (h < minSize) {
        w = h * aspectMultiplier;
      }
    }

    return { newWidth: w, newHeight: h };
  }

  draw(crop: Region = this.region) {
    if (!this.cropFrame) {
      return;
    }

    this.cropFrame.style.left = `${crop.x}px`;
    this.cropFrame.style.top = `${crop.y}px`;
    this.cropFrame.style.width = `${crop.width}px`;
    this.cropFrame.style.height = `${crop.height}px`;

    if (!this.overlayEl) {
      return;
    }

    this.overlayEl.style.clipPath = `
    polygon(
      0% 0%,
      0% 100%,
      100% 100%,
      100% 0%,
      0% 0%,
      ${crop.x}px ${crop.y}px,
      ${crop.x + crop.width}px ${crop.y}px,
      ${crop.x + crop.width}px ${crop.y + crop.height}px,
      ${crop.x}px ${crop.y + crop.height}px,
      ${crop.x}px ${crop.y}px
    )
  `;
  }

  onImageLoad(edits: EditActions | null = null) {
    const img = this.imgElement;
    if (!this.cropAreaEl || !img) {
      return;
    }

    this.cropImageSize = { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
    const scale = this.calculateScale();

    if (edits === null) {
      const cropFrameEl = this.cropFrame;
      cropFrameEl?.classList.add('transition');
      this.region = this.normalizeCropArea(scale);
      cropFrameEl?.addEventListener('transitionend', () => cropFrameEl?.classList.remove('transition'), {
        passive: true,
      });
    } else {
      const cropEdit = edits.find((e) => e.action === AssetEditAction.Crop);

      if (cropEdit) {
        const params = cropEdit.parameters as CropParameters;

        // convert from original image coordinates to loaded preview image coordinates
        // eslint-disable-next-line prefer-const
        let { x, y, width, height } = this.convertRegion({
          region: params,
          from: this.originalImageSize,
          to: this.cropImageSize,
        });

        // Transform crop coordinates to account for mirroring
        // The stored coordinates are for the original image, but we display mirrored
        // So we need to mirror the crop coordinates to match the preview
        if (this.mirrorHorizontal) {
          x = img.width - x - width;
        }
        if (this.mirrorVertical) {
          y = img.height - y - height;
        }

        // Convert from absolute pixel coordinates to display coordinates
        this.region = {
          x: x * scale,
          y: y * scale,
          width: width * scale,
          height: height * scale,
        };
      } else {
        this.region = {
          x: 0,
          y: 0,
          width: img.width * scale,
          height: img.height * scale,
        };
      }
    }
    this.cropImageScale = scale;

    this.draw();
    if (this.initializing && edits !== null) {
      this.initializing = false;
      this.isReady = true;
      this.baseline = JSON.stringify(this.getEdits());
      this.history.reset(this.snapshot());
      this.syncHistory();
    }
  }

  calculateScale(): number {
    const img = this.imgElement;
    const cropArea = this.cropAreaEl;

    if (!cropArea || !img) {
      return 1;
    }

    let containerWidth = cropArea.clientWidth;
    let containerHeight = cropArea.clientHeight;
    if (this.viewportEl) {
      const style = getComputedStyle(this.viewportEl);
      const pixels = (value: string) => Number(value.replace('px', ''));
      containerWidth = this.viewportEl.clientWidth - pixels(style.paddingLeft) - pixels(style.paddingRight);
      containerHeight = this.viewportEl.clientHeight - pixels(style.paddingTop) - pixels(style.paddingBottom);
      if (this.normalizedRotation % 180 !== 0) [containerWidth, containerHeight] = [containerHeight, containerWidth];
    }

    // Fit image to container while maintaining aspect ratio
    let scale = containerWidth / img.width;
    if (img.height * scale > containerHeight) {
      scale = containerHeight / img.height;
    }

    return scale;
  }

  normalizeCropArea(scale: number) {
    const img = this.imgElement;
    if (!img) {
      return this.region;
    }

    const scaleRatio = scale / this.cropImageScale;
    const scaledRegion = {
      x: this.region.x * scaleRatio,
      y: this.region.y * scaleRatio,
      width: this.region.width * scaleRatio,
      height: this.region.height * scaleRatio,
    };

    // Constrain to scaled image bounds
    return this.constrainToBounds(scaledRegion, {
      width: img.width * scale,
      height: img.height * scale,
    });
  }

  resizeCanvas() {
    const img = this.imgElement;
    const cropArea = this.cropAreaEl;

    if (!cropArea || !img) {
      return;
    }

    const scale = this.calculateScale();
    this.region = this.normalizeCropArea(scale);
    this.cropImageScale = scale;

    this.draw();
  }

  handleCropKey(event: KeyboardEvent, boundary: ResizeBoundary) {
    const delta = event.shiftKey ? 10 : 1;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-delta, 0],
      ArrowRight: [delta, 0],
      ArrowUp: [0, -delta],
      ArrowDown: [0, delta],
    };
    const direction = directions[event.key];
    if (!direction || this.isSaving || this.comparing) return;
    event.preventDefault();
    this.commitGesture();
    // The crop is stored in image coordinates, while arrow keys refer to the screen.
    const angle = (-this.normalizedRotation * Math.PI) / 180;
    const [screenX, screenY] = direction;
    const dx = Math.round(screenX * Math.cos(angle) - screenY * Math.sin(angle));
    const dy = Math.round(screenX * Math.sin(angle) + screenY * Math.cos(angle));
    if (boundary === ResizeBoundary.None) {
      this.dragAnchor = { x: 0, y: 0 };
      this.moveCrop(this.region.x + dx, this.region.y + dy);
    } else {
      this.resizeSide = boundary;
      const left = [ResizeBoundary.Left, ResizeBoundary.TopLeft, ResizeBoundary.BottomLeft].includes(boundary);
      const top = [ResizeBoundary.Top, ResizeBoundary.TopLeft, ResizeBoundary.TopRight].includes(boundary);
      this.resizeCrop(
        this.region.x + (left ? 0 : this.region.width) + dx,
        this.region.y + (top ? 0 : this.region.height) + dy,
      );
      this.resizeSide = ResizeBoundary.None;
      this.isInteracting = false;
    }
    this.commitGesture();
  }

  handlePointerDownOn(e: PointerEvent, resizeBoundary: ResizeBoundary) {
    if (e.button !== 0) {
      return;
    }

    if (this.comparing || this.isSaving || !this.isReady) return;
    this.commitGesture();
    this.isInteracting = true;
    this.resizeSide = resizeBoundary;
    if (resizeBoundary === ResizeBoundary.None) {
      this.isDragging = true;
      const { mouseX, mouseY } = this.getMousePosition(e);
      this.dragAnchor = { x: mouseX - this.region.x, y: mouseY - this.region.y };
    }

    document.body.style.userSelect = 'none';
  }

  handleMouseMove(e: MouseEvent) {
    if (this.isSaving || !this.isInteracting) return;
    if (!this.cropAreaEl) {
      return;
    }

    const { mouseX, mouseY } = this.getMousePosition(e);

    if (this.isDragging) {
      this.moveCrop(mouseX, mouseY);
    } else if (this.resizeSide !== ResizeBoundary.None) {
      this.resizeCrop(mouseX, mouseY);
    }
  }

  handleMouseUp() {
    if (!this.isInteracting) return;
    this.commitGesture();
    document.body.style.userSelect = '';

    this.isInteracting = false;
    this.isDragging = false;
    this.resizeSide = ResizeBoundary.None;
  }

  getMousePosition(e: MouseEvent) {
    if (!this.cropAreaEl) {
      throw new Error('Crop area is undefined');
    }
    const clientRect = this.cropAreaEl.getBoundingClientRect();

    switch (this.normalizedRotation) {
      case 90: {
        return {
          mouseX: e.clientY - clientRect.top,
          mouseY: -e.clientX + clientRect.right,
        };
      }
      case 180: {
        return {
          mouseX: -e.clientX + clientRect.right,
          mouseY: -e.clientY + clientRect.bottom,
        };
      }
      case 270: {
        return {
          mouseX: -e.clientY + clientRect.bottom,
          mouseY: e.clientX - clientRect.left,
        };
      }
      // also case 0:
      default: {
        return {
          mouseX: e.clientX - clientRect.left,
          mouseY: e.clientY - clientRect.top,
        };
      }
    }
  }

  moveCrop(mouseX: number, mouseY: number) {
    const cropArea = this.cropAreaEl;
    if (!cropArea) {
      return;
    }

    this.region.x = clamp(mouseX - this.dragAnchor.x, 0, cropArea.clientWidth - this.region.width);
    this.region.y = clamp(mouseY - this.dragAnchor.y, 0, cropArea.clientHeight - this.region.height);

    this.draw();
  }

  resizeCrop(mouseX: number, mouseY: number) {
    const canvas = this.cropAreaEl;
    const currentCrop = this.region;
    if (!canvas) {
      return;
    }
    this.isInteracting = true;

    const { x, y, width, height } = currentCrop;
    const minSize = 50;
    let newRegion = { ...currentCrop };

    let desiredWidth = width;
    let desiredHeight = height;

    // Width
    switch (this.resizeSide) {
      case ResizeBoundary.Left:
      case ResizeBoundary.TopLeft:
      case ResizeBoundary.BottomLeft: {
        desiredWidth = Math.max(minSize, width + (x - Math.max(mouseX, 0)));
        break;
      }
      case ResizeBoundary.Right:
      case ResizeBoundary.TopRight:
      case ResizeBoundary.BottomRight: {
        desiredWidth = Math.max(minSize, Math.max(mouseX, 0) - x);
        break;
      }
      // no default
    }

    // Height
    switch (this.resizeSide) {
      case ResizeBoundary.Top:
      case ResizeBoundary.TopLeft:
      case ResizeBoundary.TopRight: {
        desiredHeight = Math.max(minSize, height + (y - Math.max(mouseY, 0)));
        break;
      }
      case ResizeBoundary.Bottom:
      case ResizeBoundary.BottomLeft:
      case ResizeBoundary.BottomRight: {
        desiredHeight = Math.max(minSize, Math.max(mouseY, 0) - y);
        break;
      }
      // no default
    }

    // Old
    switch (this.resizeSide) {
      case ResizeBoundary.None: {
        break;
      }
      case ResizeBoundary.Left: {
        const { newWidth: w, newHeight: h } = this.keepAspectRatio(desiredWidth, height);
        const finalWidth = clamp(w, minSize, canvas.clientWidth);
        newRegion = {
          x: Math.max(0, x + width - finalWidth),
          y,
          width: finalWidth,
          height: clamp(h, minSize, canvas.clientHeight),
        };
        break;
      }
      case ResizeBoundary.Right: {
        const { newWidth: w, newHeight: h } = this.keepAspectRatio(desiredWidth, height);
        newRegion = {
          ...newRegion,
          width: clamp(w, minSize, canvas.clientWidth - x),
          height: clamp(h, minSize, canvas.clientHeight),
        };
        break;
      }
      case ResizeBoundary.Top: {
        const { newWidth: w, newHeight: h } = this.adjustDimensions(
          desiredWidth,
          desiredHeight,
          this.cropAspectRatio,
          canvas.clientWidth,
          canvas.clientHeight,
          minSize,
        );
        newRegion = {
          x,
          y: Math.max(0, y + height - h),
          width: w,
          height: h,
        };
        break;
      }
      case ResizeBoundary.Bottom: {
        const { newWidth: w, newHeight: h } = this.adjustDimensions(
          desiredWidth,
          desiredHeight,
          this.cropAspectRatio,
          canvas.clientWidth,
          canvas.clientHeight - y,
          minSize,
        );
        newRegion = {
          ...newRegion,
          width: w,
          height: h,
        };
        break;
      }
      case ResizeBoundary.TopLeft: {
        const { newWidth: w, newHeight: h } = this.adjustDimensions(
          desiredWidth,
          desiredHeight,
          this.cropAspectRatio,
          canvas.clientWidth,
          canvas.clientHeight,
          minSize,
        );
        newRegion = {
          x: Math.max(0, x + width - w),
          y: Math.max(0, y + height - h),
          width: w,
          height: h,
        };
        break;
      }
      case ResizeBoundary.TopRight: {
        const { newWidth: w, newHeight: h } = this.adjustDimensions(
          desiredWidth,
          desiredHeight,
          this.cropAspectRatio,
          canvas.clientWidth - x,
          y + height,
          minSize,
        );
        newRegion = {
          x,
          y: Math.max(0, y + height - h),
          width: w,
          height: h,
        };
        break;
      }
      case ResizeBoundary.BottomLeft: {
        const { newWidth: w, newHeight: h } = this.adjustDimensions(
          desiredWidth,
          desiredHeight,
          this.cropAspectRatio,
          canvas.clientWidth,
          canvas.clientHeight - y,
          minSize,
        );
        newRegion = {
          x: Math.max(0, x + width - w),
          y,
          width: w,
          height: h,
        };
        break;
      }
      case ResizeBoundary.BottomRight: {
        const { newWidth: w, newHeight: h } = this.adjustDimensions(
          desiredWidth,
          desiredHeight,
          this.cropAspectRatio,
          canvas.clientWidth - x,
          canvas.clientHeight - y,
          minSize,
        );
        newRegion = {
          ...newRegion,
          width: w,
          height: h,
        };
        break;
      }
    }

    // Constrain the region to canvas bounds
    this.region = {
      ...newRegion,
      x: Math.max(0, Math.min(newRegion.x, canvas.clientWidth - newRegion.width)),
      y: Math.max(0, Math.min(newRegion.y, canvas.clientHeight - newRegion.height)),
    };

    this.draw();
  }

  resetCrop() {
    this.cropAspectRatio = 'free';
    this.region = {
      x: 0,
      y: 0,
      width: this.previewImageSize.width,
      height: this.previewImageSize.height,
    };
    this.draw();
  }

  rotateAspectRatio() {
    const aspectRatio = this.cropAspectRatio;
    if (aspectRatio === 'free' || aspectRatio === 'reset') {
      return;
    }

    const [widthRatio, heightRatio] = aspectRatio.split(':', 2);
    this.setAspectRatio(`${heightRatio}:${widthRatio}`);
  }

  // Coordinate conversion helpers
  convertRegion(settings: RegionConvertParams) {
    const { region, from: fromSize, to: toSize } = settings;
    const scaleX = toSize.width / fromSize.width;
    const scaleY = toSize.height / fromSize.height;

    return {
      x: Math.round(region.x * scaleX),
      y: Math.round(region.y * scaleY),
      width: Math.round(region.width * scaleX),
      height: Math.round(region.height * scaleY),
    };
  }

  getRegionInPreviewCoords(region: Region) {
    return {
      x: Math.round(region.x / this.cropImageScale),
      y: Math.round(region.y / this.cropImageScale),
      width: Math.round(region.width / this.cropImageScale),
      height: Math.round(region.height / this.cropImageScale),
    };
  }

  // Apply mirror transformation to coordinates
  applyMirrorToCoords(region: Region, imageSize: ImageDimensions): Region {
    let { x, y } = region;
    const { width, height } = region;

    if (this.mirrorHorizontal) {
      x = imageSize.width - x - width;
    }
    if (this.mirrorVertical) {
      y = imageSize.height - y - height;
    }

    return { x, y, width, height };
  }

  // Constrain region to bounds
  constrainToBounds(region: Region, bounds: ImageDimensions): Region {
    const { x, y, width, height } = region;
    return {
      x: Math.max(0, Math.min(x, bounds.width - width)),
      y: Math.max(0, Math.min(y, bounds.height - height)),
      width: Math.min(width, bounds.width - Math.max(0, x)),
      height: Math.min(height, bounds.height - Math.max(0, y)),
    };
  }
}

export const transformManager = new TransformManager();
