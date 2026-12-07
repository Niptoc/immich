import type { EditActions } from '#lib/managers/edit/edit-manager.svelte.ts';
import type { MirrorParameters, RotateParameters } from '@immich/sdk';
import { compose, flipX, flipY, identity, rotate } from 'transformation-matrix';

// eslint-disable-next-line unicorn/no-unnecessary-parameters
const isCloseToZero = (x: number, epsilon: number = 1e-15) => Math.abs(x) < epsilon;

export const normalizeTransformEdits = (
  edits: EditActions,
): {
  rotation: number;
  mirrorHorizontal: boolean;
  mirrorVertical: boolean;
} => {
  const { a, b, c, d } = buildAffineFromEdits(edits);
  const reflected = a * d < b * c;
  const angle = (Math.atan2(reflected ? c : -b, a) * 180) / Math.PI;
  return {
    rotation: (((Math.round(angle * 1e10) / 1e10) % 360) + 360) % 360,
    mirrorHorizontal: false,
    mirrorVertical: reflected,
  };
};

export const buildAffineFromEdits = (edits: EditActions) =>
  compose(
    identity(),
    ...edits.map((edit) => {
      switch (edit.action) {
        case 'rotate': {
          const parameters = edit.parameters as RotateParameters;
          const angleInRadians = (-parameters.angle * Math.PI) / 180;
          return rotate(angleInRadians);
        }
        case 'mirror': {
          const parameters = edit.parameters as MirrorParameters;
          return parameters.axis === 'horizontal' ? flipY() : flipX();
        }
        default: {
          return identity();
        }
      }
    }),
  );
