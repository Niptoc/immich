import { factory } from '#test/unit/factories.ts';
import { AssetEditAction, defaultPhotoAdjustments, defaults } from '@immich/sdk';
import { tick } from 'svelte';
import { ResizeBoundary, TransformManager } from './transform-manager.svelte';

describe('photo editor session', () => {
  function setup() {
    const manager = new TransformManager();
    manager.imgElement = new Image(1000, 600);
    manager.cropImageSize = { width: 1000, height: 600 };
    manager.originalImageSize = { width: 1000, height: 600 };
    manager.region = { x: 0, y: 0, width: 1000, height: 600 };
    manager.cropAreaEl = document.createElement('div');
    Object.defineProperties(manager.cropAreaEl, { clientWidth: { value: 1000 }, clientHeight: { value: 600 } });
    manager.isReady = true;
    manager.commitGesture();
    return manager;
  }

  it('groups a slider gesture and retains redo through viewport changes', async () => {
    const manager = setup();
    for (const angle of [1, 2.5, 12.3]) manager.setStraighten(angle);
    manager.commitGesture();
    await tick();
    expect(manager.canUndo).toBe(true);
    await manager.undo();
    expect(manager.straightenAngle).toBe(0);
    expect(manager.canUndo).toBe(false);
    manager.resizeCanvas();
    await manager.redo();
    expect(manager.straightenAngle).toBe(12.3);
    manager.comparing = true;
    manager.comparing = false;
    await manager.undo();
    expect(manager.straightenAngle).toBe(0);
  });

  it('resets each setting independently and restores a global reset', async () => {
    const manager = setup();
    manager.setStraighten(12.3);
    manager.mirror('horizontal');
    await manager.rotate(90);
    manager.region = { x: 10, y: 20, width: 400, height: 300 };
    manager.commitGesture();
    await manager.resetSetting('straighten');
    expect(manager.straightenAngle).toBe(0);
    expect(manager.mirrorHorizontal).toBe(true);
    expect(manager.imageRotation).toBe(90);
    expect(manager.region).toEqual({ x: 10, y: 20, width: 400, height: 300 });
    await manager.undo();
    expect(manager.straightenAngle).toBe(12.3);
    await manager.resetAllChanges();
    expect(manager.canReset).toBe(false);
    await manager.undo();
    expect(manager.straightenAngle).toBe(12.3);
    expect(manager.imageRotation).toBe(90);
    expect(manager.mirrorHorizontal).toBe(true);
    expect(manager.region.width).toBeCloseTo(400);
  });

  it('prevents edits during a save and rejects non-finite numeric input', async () => {
    const manager = setup();
    manager.setStraighten(NaN);
    expect(manager.straightenAngle).toBe(0);
    manager.isSaving = true;
    manager.setStraighten(12.3);
    manager.mirror('horizontal');
    await manager.rotate(90);
    expect(manager.getEdits()).toEqual([]);
  });

  it('restores saved geometry when reopening and returns to the saved state after undo', async () => {
    const manager = setup();
    const asset = factory.asset({ width: 1000, height: 600 });
    await manager.onActivate(asset, [
      { action: AssetEditAction.Crop, parameters: { x: 100, y: 80, width: 500, height: 300 } },
      { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      { action: AssetEditAction.Straighten, parameters: { angle: -3.2 } },
    ]);
    manager.imgElement!.width = 1000;
    manager.imgElement!.height = 600;
    manager.imgElement!.dispatchEvent(new Event('load'));
    expect(manager.isReady).toBe(true);
    expect(manager.straightenAngle).toBe(-3.2);
    expect(manager.hasChanges).toBe(false);
    expect(manager.getEdits()).toContainEqual({
      action: AssetEditAction.Crop,
      parameters: { x: 100, y: 80, width: 500, height: 300 },
    });
    manager.setStraighten(7.1);
    manager.commitGesture();
    expect(manager.hasChanges).toBe(true);
    await manager.undo();
    expect(manager.straightenAngle).toBe(-3.2);
    expect(manager.hasChanges).toBe(false);
    const sourceSize = { ...manager.cropImageSize };
    for (let turn = 0; turn < 4; turn++) await manager.rotate(90);
    expect(manager.cropImageSize).toEqual(sourceSize);
    expect(manager.hasChanges).toBe(false);
    manager.onDeactivate();
  });

  it.each([
    [0, 10, 0],
    [90, 0, -10],
    [180, -10, 0],
    [270, 0, 10],
  ])('moves the crop visually right with the keyboard after a %i° rotation', (angle, dx, dy) => {
    const manager = setup();
    manager.imageRotation = angle;
    manager.region = { x: 200, y: 150, width: 400, height: 200 };
    manager.handleCropKey(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }), ResizeBoundary.None);
    expect(manager.region).toEqual({ x: 200 + dx, y: 150 + dy, width: 400, height: 200 });
  });

  it.each([0, 90, 180, 270])('crops the selected source region after a %i° rotation', async (angle) => {
    const manager = setup();
    await manager.rotate(angle);
    const rect = { left: 100, top: 100, right: angle % 180 ? 700 : 1100, bottom: angle % 180 ? 1100 : 700 };
    vi.spyOn(manager.cropAreaEl!, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
    // The source point (700, 450), expressed in the rotated screen coordinates.
    const points: Record<number, [number, number]> = {
      0: [800, 550],
      90: [250, 800],
      180: [400, 250],
      270: [550, 400],
    };
    const [clientX, clientY] = points[angle];
    manager.region = { x: 100, y: 100, width: 900, height: 500 };
    manager.resizeSide = ResizeBoundary.BottomRight;
    manager.isInteracting = true;
    manager.handleMouseMove(new MouseEvent('pointermove', { clientX, clientY }));
    manager.handleMouseUp();
    expect(manager.getEdits()).toContainEqual({
      action: AssetEditAction.Crop,
      parameters: { x: 100, y: 100, width: 600, height: 350 },
    });
  });
  it('shares colour, filter and geometric changes in one undo history', async () => {
    const manager = setup();
    manager.setAdjustment('brightness', 20);
    manager.setAdjustment('saturation', 30);
    manager.commitGesture();
    manager.setFilter('warm');
    await manager.rotate(90);
    manager.resetAdjustments('light');
    expect(manager.adjustments.brightness).toBe(0);
    expect(manager.adjustments.saturation).toBe(30);
    expect(manager.adjustments.filter).toBe('warm');
    expect(manager.imageRotation).toBe(90);
    await manager.undo();
    expect(manager.adjustments.brightness).toBe(20);
    await manager.resetAllChanges();
    expect(manager.adjustments).toEqual(defaultPhotoAdjustments());
    await manager.undo();
    expect(manager.adjustments.brightness).toBe(20);
    expect(manager.adjustments.filter).toBe('warm');
    expect(manager.imageRotation).toBe(90);
  });

  it('restores saved adjustments including a selected filter at zero intensity', async () => {
    const manager = setup();
    const adjustments = {
      ...defaultPhotoAdjustments(),
      brightness: 15,
      saturation: -20,
      filter: 'cool' as const,
      intensity: 0,
    };
    const asset = factory.asset({ width: 1000, height: 600 });
    await manager.onActivate(asset, [{ action: AssetEditAction.Adjust, parameters: adjustments }]);
    manager.imgElement!.width = 1000;
    manager.imgElement!.height = 600;
    manager.imgElement!.dispatchEvent(new Event('load'));
    expect(manager.adjustments).toEqual(adjustments);
    expect(manager.hasChanges).toBe(false);
    expect(manager.getEdits()).toContainEqual({ action: AssetEditAction.Adjust, parameters: adjustments });
    manager.setAdjustment('brightness', 50);
    manager.commitGesture();
    await manager.undo();
    expect(manager.hasChanges).toBe(false);
    expect(manager.adjustments).toEqual(adjustments);
    manager.onDeactivate();
  });

  it('uses absolute auto values, preserves colour/filter/geometry and groups auto into one undo step', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    try {
      const manager = setup();
      manager.region = { x: 100, y: 100, width: 500, height: 300 };
      manager.setAdjustment('saturation', 15);
      manager.setFilter('warm');
      const crop = { ...manager.region };
      const analyse = () =>
        Promise.resolve(new Uint8ClampedArray(Array.from({ length: 128 }, (_, i) => [i, i, i, 255]).flat()));
      expect(await manager.autoEnhance(analyse)).toBe(true);
      const auto = { ...manager.adjustments };
      expect(auto.brightness).toBeGreaterThan(0);
      expect(await manager.autoEnhance(analyse)).toBe(true);
      expect(manager.adjustments).toEqual(auto);
      expect(manager.region).toEqual(crop);
      await manager.undo();
      expect(manager.adjustments.brightness).toBe(0);
      expect(manager.adjustments.saturation).toBe(15);
      expect(manager.adjustments.filter).toBe('warm');
      await manager.redo();
      expect(manager.adjustments).toEqual(auto);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('discards an analysis when the crop changes before completion', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    try {
      const manager = setup();
      let finish: ((pixels: Uint8ClampedArray) => void) | undefined;
      const pending = manager.autoEnhance(
        () =>
          new Promise<Uint8ClampedArray>((resolve) => {
            finish = resolve;
          }),
      );
      await vi.waitFor(() => expect(finish).toBeDefined());
      manager.region = { x: 100, y: 100, width: 500, height: 300 };
      finish!(new Uint8ClampedArray([10, 10, 10, 255]));
      expect(await pending).toBe(false);
      expect(manager.adjustments).toEqual(defaultPhotoAdjustments());
      expect(manager.isAutoEnhancing).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('previews the AI light values and applies them as one reversible edit', async () => {
    const manager = setup();
    const image = new Image();
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 10;
    image.src = canvas.toDataURL();
    await image.decode();
    manager.imgElement = image;
    manager.setAdjustment('saturation', 18);
    manager.commitGesture();
    const settings = {
      brightness: 12,
      contrast: 4,
      shadows: 8,
      highlights: -3,
      whitePoint: 0,
      blackPoint: 0,
      temperature: -10,
      tint: 0,
      saturation: 6,
    };
    const fetchPreview = vi.fn(() => Promise.resolve(Response.json({ status: 'ready', scene: 'indoor', settings })));
    const originalFetch = defaults.fetch;
    defaults.fetch = fetchPreview;
    try {
      await manager.requestRetouch('asset-id');
      expect(fetchPreview).toHaveBeenCalledOnce();
      expect(manager.adjustments.brightness).toBe(0);
      expect(manager.retouchScene).toBe('indoor');
      expect(manager.previewAdjustments.brightness).toBe(12);
      expect(manager.previewAdjustments.temperature).toBe(-10);
      manager.setRetouchIntensity(50);
      expect(manager.previewAdjustments.brightness).toBe(6);
      expect(manager.previewAdjustments.temperature).toBe(-5);
      // Colour values are absolute targets: 18 → 6 at half strength gives 12.
      expect(manager.previewAdjustments.saturation).toBe(12);
      manager.retouchBefore = true;
      expect(manager.previewAdjustments.brightness).toBe(0);
      manager.applyRetouch();
      expect(manager.adjustments.brightness).toBe(6);
      expect(manager.adjustments.saturation).toBe(12);
      expect(manager.retouchSuggestion).toBeUndefined();
      await manager.undo();
      expect(manager.adjustments.brightness).toBe(0);
      expect(manager.adjustments.saturation).toBe(18);
    } finally {
      defaults.fetch = originalFetch;
    }
  });
});
