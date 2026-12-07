/** Zoom needed to keep a rotated image inside its original, axis-aligned bounds. */
export const straightenScale = (
  width: number,
  height: number,
  angle: number,
): number => {
  const radians = (angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  return Math.max(cos + (height / width) * sin, cos + (width / height) * sin);
};

export const straightenGeometry = (
  width: number,
  height: number,
  angle: number,
) => {
  const zoom = straightenScale(width, height, angle);
  const cropWidth =
    angle === 0 ? width : Math.max(1, Math.floor(width / zoom) - 2);
  const cropHeight =
    angle === 0 ? height : Math.max(1, Math.floor(height / zoom) - 2);
  return {
    cropWidth,
    cropHeight,
    scaleX: width / cropWidth,
    scaleY: height / cropHeight,
  };
};

/** One history entry per completed gesture, independent of viewport size. */
export class PhotoEditHistory<T> {
  private entries: T[] = [];
  private index = -1;

  get canUndo() {
    return this.index > 0;
  }
  get canRedo() {
    return this.index < this.entries.length - 1;
  }

  reset(value: T) {
    this.entries = [structuredClone(value)];
    this.index = 0;
  }

  push(value: T) {
    if (JSON.stringify(this.entries[this.index]) === JSON.stringify(value))
      return;
    this.entries.splice(this.index + 1);
    this.entries.push(structuredClone(value));
    this.index++;
  }

  undo(): T | undefined {
    if (!this.canUndo) return;
    return structuredClone(this.entries[--this.index]);
  }

  redo(): T | undefined {
    if (!this.canRedo) return;
    return structuredClone(this.entries[++this.index]);
  }
}
