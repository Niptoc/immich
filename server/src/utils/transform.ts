import { straightenGeometry } from '@immich/sdk';
import { Matrix, applyToPoint, compose, flipX, flipY, identity, rotate, scale, translate } from 'transformation-matrix';
import { AssetEditAction, AssetEditActionItem } from 'src/dtos/editing.dto.js';
import { AssetOcrResponseDto } from 'src/dtos/ocr.dto.js';
import type { ImageDimensions } from 'src/types.js';

export const getOutputDimensions = (
  edits: AssetEditActionItem[],
  startingDimensions: ImageDimensions,
): ImageDimensions => {
  let { width, height } = startingDimensions;

  const crop = edits.find((edit) => edit.action === AssetEditAction.Crop);
  if (crop) {
    width = crop.parameters.width;
    height = crop.parameters.height;
  }

  for (const edit of edits) {
    if (edit.action !== AssetEditAction.Rotate) {
      continue;
    }

    const angleDegrees = edit.parameters.angle;
    if (angleDegrees === 90 || angleDegrees === 270) {
      [width, height] = [height, width];
    }
  }

  return { width, height };
};

/** Rotations and mirrors as one matrix; the Sharp-rendered straighten/adjust pipeline uses it. */
export const createAffineMatrix = (
  edits: AssetEditActionItem[],
  scalingParameters?: {
    pointSpace: ImageDimensions;
    targetSpace: ImageDimensions;
  },
): Matrix => {
  let scalingMatrix: Matrix = identity();

  if (scalingParameters) {
    const { pointSpace, targetSpace } = scalingParameters;
    const scaleX = targetSpace.width / pointSpace.width;
    scalingMatrix = scale(scaleX);
  }

  return compose(
    scalingMatrix,
    ...edits.map((edit) => {
      switch (edit.action) {
        case 'rotate': {
          const angleInRadians = (-edit.parameters.angle * Math.PI) / 180;
          return rotate(angleInRadians);
        }
        case 'mirror': {
          return edit.parameters.axis === 'horizontal' ? flipY() : flipX();
        }
        default: {
          return identity();
        }
      }
    }),
  );
};

export type Point = { x: number; y: number };

/** Fine rotation preserves the source coordinate space before the legacy crop/orientation edits. */
export const transformStraightenPoints = (
  points: Point[],
  dimensions: ImageDimensions,
  angle: number,
  inverse = false,
): Point[] => {
  if (angle === 0) return points;
  const { width, height } = dimensions;
  const { scaleX, scaleY } = straightenGeometry(width, height, angle);
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians),
    sin = Math.sin(radians);
  return points.map((point) => {
    let x = point.x - width / 2,
      y = point.y - height / 2;
    if (inverse) {
      x /= scaleX;
      y /= scaleY;
    }
    const rotatedX = inverse ? cos * x + sin * y : cos * x - sin * y;
    const rotatedY = inverse ? -sin * x + cos * y : sin * x + cos * y;
    return { x: width / 2 + rotatedX * (inverse ? 1 : scaleX), y: height / 2 + rotatedY * (inverse ? 1 : scaleY) };
  });
};

type TransformState = {
  points: Point[];
  currentWidth: number;
  currentHeight: number;
};

/**
Transforms an array of points through a series of edit operations (crop, rotate, mirror).
Points should be in absolute pixel coordinates relative to the starting dimensions.
*/
export const transformPoints = (
  points: Point[],
  edits: AssetEditActionItem[],
  startingDimensions: ImageDimensions,
  { inverse = false, originalDimensions }: { inverse?: boolean; originalDimensions?: ImageDimensions } = {},
): TransformState => {
  let currentWidth = startingDimensions.width;
  let currentHeight = startingDimensions.height;
  let transformedPoints = [...points];
  const straighten = edits.find((edit) => edit.action === 'straighten');
  if (!inverse && straighten)
    transformedPoints = transformStraightenPoints(transformedPoints, startingDimensions, straighten.parameters.angle);

  // Handle crop first if not inverting
  if (!inverse) {
    const crop = edits.find((edit) => edit.action === 'crop');
    if (crop) {
      const { x: cropX, y: cropY, width: cropWidth, height: cropHeight } = crop.parameters;
      transformedPoints = transformedPoints.map((p) => ({
        x: p.x - cropX,
        y: p.y - cropY,
      }));
      currentWidth = cropWidth;
      currentHeight = cropHeight;
    }
  }

  // Apply rotate and mirror transforms
  const editSequence = inverse ? edits.toReversed() : edits;
  for (const edit of editSequence) {
    let matrix: Matrix = identity();
    if (edit.action === 'rotate') {
      const angleDegrees = edit.parameters.angle;
      const angleRadians = (angleDegrees * Math.PI) / 180;
      const newWidth = angleDegrees === 90 || angleDegrees === 270 ? currentHeight : currentWidth;
      const newHeight = angleDegrees === 90 || angleDegrees === 270 ? currentWidth : currentHeight;

      matrix = compose(
        translate(newWidth / 2, newHeight / 2),
        rotate(inverse ? -angleRadians : angleRadians),
        translate(-currentWidth / 2, -currentHeight / 2),
      );

      currentWidth = newWidth;
      currentHeight = newHeight;
    } else if (edit.action === 'mirror') {
      matrix = compose(
        translate(currentWidth / 2, currentHeight / 2),
        edit.parameters.axis === 'horizontal' ? flipY() : flipX(),
        translate(-currentWidth / 2, -currentHeight / 2),
      );
    } else {
      // Skip non-affine transformations
      continue;
    }

    transformedPoints = transformedPoints.map((p) => applyToPoint(matrix, p));
  }

  // Handle crop last if inverting
  if (inverse) {
    const crop = edits.find((edit) => edit.action === 'crop');
    if (crop) {
      const { x: cropX, y: cropY } = crop.parameters;
      transformedPoints = transformedPoints.map((p) => ({
        x: p.x + cropX,
        y: p.y + cropY,
      }));
    }
  }

  if (inverse && straighten) {
    transformedPoints = transformStraightenPoints(
      transformedPoints,
      originalDimensions ?? { width: currentWidth, height: currentHeight },
      straighten.parameters.angle,
      true,
    );
  }
  return {
    points: transformedPoints,
    currentWidth,
    currentHeight,
  };
};

export type FaceBoundingBox = {
  boundingBoxX1: number;
  boundingBoxX2: number;
  boundingBoxY1: number;
  boundingBoxY2: number;
  imageWidth: number;
  imageHeight: number;
};

export const transformFaceBoundingBox = (
  box: FaceBoundingBox,
  edits: AssetEditActionItem[],
  imageDimensions: ImageDimensions,
): FaceBoundingBox => {
  if (edits.length === 0) {
    return box;
  }

  const scaleX = imageDimensions.width / box.imageWidth;
  const scaleY = imageDimensions.height / box.imageHeight;

  const topLeft = { x: box.boundingBoxX1 * scaleX, y: box.boundingBoxY1 * scaleY };
  const bottomRight = { x: box.boundingBoxX2 * scaleX, y: box.boundingBoxY2 * scaleY };
  // Two opposite corners describe the box under crop, quarter turns and mirrors (same rounding as upstream);
  // a fine rotation (straighten) needs all four corners to bound the rotated box.
  const points: Point[] = edits.some((edit) => edit.action === AssetEditAction.Straighten)
    ? [topLeft, { x: bottomRight.x, y: topLeft.y }, bottomRight, { x: topLeft.x, y: bottomRight.y }]
    : [topLeft, bottomRight];

  const { points: transformedPoints, currentWidth, currentHeight } = transformPoints(points, edits, imageDimensions);

  // Ensure x1,y1 is top-left and x2,y2 is bottom-right
  const xs = transformedPoints.map((point) => point.x);
  const ys = transformedPoints.map((point) => point.y);
  return {
    boundingBoxX1: Math.trunc(Math.min(...xs)),
    boundingBoxY1: Math.trunc(Math.min(...ys)),
    boundingBoxX2: Math.trunc(Math.max(...xs)),
    boundingBoxY2: Math.trunc(Math.max(...ys)),
    imageWidth: currentWidth,
    imageHeight: currentHeight,
  };
};

export const inverseTransformFaceBoundingBox = (
  box: FaceBoundingBox,
  edits: AssetEditActionItem[],
  { editedDimensions, originalDimensions }: { editedDimensions: ImageDimensions; originalDimensions: ImageDimensions },
): FaceBoundingBox => {
  if (edits.length === 0) {
    return box;
  }

  const scale = editedDimensions.width / box.imageWidth;
  const topLeft = { x: box.boundingBoxX1 * scale, y: box.boundingBoxY1 * scale };
  const bottomRight = { x: box.boundingBoxX2 * scale, y: box.boundingBoxY2 * scale };
  // A fine rotation (straighten) needs all four corners to bound the box in the original image.
  const points: Point[] = edits.some((edit) => edit.action === AssetEditAction.Straighten)
    ? [topLeft, { x: bottomRight.x, y: topLeft.y }, bottomRight, { x: topLeft.x, y: bottomRight.y }]
    : [topLeft, bottomRight];

  const transformed = transformPoints(points, edits, editedDimensions, { inverse: true, originalDimensions }).points;
  const xs = transformed.map((point) => point.x);
  const ys = transformed.map((point) => point.y);
  return {
    boundingBoxX1: Math.round(Math.min(...xs)),
    boundingBoxY1: Math.round(Math.min(...ys)),
    boundingBoxX2: Math.round(Math.max(...xs)),
    boundingBoxY2: Math.round(Math.max(...ys)),
    imageWidth: originalDimensions.width,
    imageHeight: originalDimensions.height,
  };
};

const reorderQuadPointsForRotation = (points: Point[], rotationDegrees: number): Point[] => {
  const [p1, p2, p3, p4] = points;
  switch (rotationDegrees) {
    case 90: {
      return [p4, p1, p2, p3];
    }
    case 180: {
      return [p3, p4, p1, p2];
    }
    case 270: {
      return [p2, p3, p4, p1];
    }
    default: {
      return points;
    }
  }
};

export const transformOcrBoundingBox = (
  box: AssetOcrResponseDto,
  edits: AssetEditActionItem[],
  imageDimensions: ImageDimensions,
): AssetOcrResponseDto => {
  if (edits.length === 0) {
    return box;
  }

  const points: Point[] = [
    { x: box.x1 * imageDimensions.width, y: box.y1 * imageDimensions.height },
    { x: box.x2 * imageDimensions.width, y: box.y2 * imageDimensions.height },
    { x: box.x3 * imageDimensions.width, y: box.y3 * imageDimensions.height },
    { x: box.x4 * imageDimensions.width, y: box.y4 * imageDimensions.height },
  ];

  const { points: transformedPoints, currentWidth, currentHeight } = transformPoints(points, edits, imageDimensions);

  // Reorder points to maintain semantic ordering (topLeft, topRight, bottomRight, bottomLeft)
  const netRotation = edits.find((e) => e.action === AssetEditAction.Rotate)?.parameters.angle ?? 0 % 360;
  const reorderedPoints = reorderQuadPointsForRotation(transformedPoints, netRotation);

  const [p1, p2, p3, p4] = reorderedPoints;
  return {
    ...box,
    x1: p1.x / currentWidth,
    y1: p1.y / currentHeight,
    x2: p2.x / currentWidth,
    y2: p2.y / currentHeight,
    x3: p3.x / currentWidth,
    y3: p3.y / currentHeight,
    x4: p4.x / currentWidth,
    y4: p4.y / currentHeight,
  };
};
