import { PhotoEditHistory, straightenGeometry } from '@immich/sdk';

describe('photo editor geometry', () => {
  it('keeps every output corner inside landscape, portrait and square sources', () => {
    for (const [width, height] of [
      [4000, 3000],
      [3000, 4000],
      [1000, 1000],
      [8000, 1000],
    ]) {
      for (const angle of [-45, -23.7, -0.1, 0, 0.1, 14.2, 45]) {
        const { scaleX, scaleY } = straightenGeometry(width, height, angle);
        const radians = (angle * Math.PI) / 180;
        for (const x of [-width / 2, width / 2])
          for (const y of [-height / 2, height / 2]) {
            const sourceX = (Math.cos(radians) * x) / scaleX + (Math.sin(radians) * y) / scaleY;
            const sourceY = (-Math.sin(radians) * x) / scaleX + (Math.cos(radians) * y) / scaleY;
            expect(Math.abs(sourceX)).toBeLessThanOrEqual(width / 2 + 1e-6);
            expect(Math.abs(sourceY)).toBeLessThanOrEqual(height / 2 + 1e-6);
          }
      }
    }
  });
});

describe('photo edit history', () => {
  it('groups a gesture, restores the loaded state and discards redo after a new edit', () => {
    const history = new PhotoEditHistory<{ angle: number }>();
    history.reset({ angle: 0 });
    const gesture = { angle: 12.3 };
    history.push(gesture);
    gesture.angle = 45;
    expect(history.undo()).toEqual({ angle: 0 });
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toEqual({ angle: 12.3 });
    history.undo();
    history.push({ angle: -4.5 });
    expect(history.canRedo).toBe(false);
    history.push({ angle: -4.5 });
    expect(history.undo()).toEqual({ angle: 0 });
  });
});
