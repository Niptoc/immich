import { createZodDto } from 'nestjs-zod';
import z from 'zod';

export enum AssetEditAction {
  Crop = 'crop',
  Adjust = 'adjust',
  Straighten = 'straighten',
  Rotate = 'rotate',
  Mirror = 'mirror',
}

export const AssetEditActionSchema = z
  .enum(AssetEditAction)
  .describe('Type of edit action to perform')
  .meta({ id: 'AssetEditAction' });

export enum MirrorAxis {
  Horizontal = 'horizontal',
  Vertical = 'vertical',
}

const MirrorAxisSchema = z.enum(['horizontal', 'vertical']).describe('Axis to mirror along').meta({ id: 'MirrorAxis' });

const CropParametersSchema = z
  .object({
    x: z.int().min(0).describe('Top-Left X coordinate of crop'),
    y: z.int().min(0).describe('Top-Left Y coordinate of crop'),
    width: z.int().min(1).describe('Width of the crop'),
    height: z.int().min(1).describe('Height of the crop'),
  })
  .meta({ id: 'CropParameters' });

const RotateParametersSchema = z
  .object({
    angle: z
      .int()
      .min(0)
      .max(270)
      .refine((v) => [0, 90, 180, 270].includes(v), {
        error: 'Angle must be one of the following values: 0, 90, 180, 270',
      })
      .describe('Rotation angle in degrees'),
  })
  .meta({ id: 'RotateParameters' });

const StraightenParametersSchema = z
  .object({
    angle: z
      .number()
      .min(-45)
      .max(45)
      .meta({ format: 'double' })
      .describe('Fine rotation in degrees, applied before crop'),
  })
  .meta({ id: 'StraightenParameters' });

export const PhotoAdjustmentsSchema = z
  .object({
    version: z.literal(1).meta({ format: 'int32' }).describe('Adjustment format version (1)'),
    brightness: z.number().min(-100).max(100).meta({ format: 'double' }),
    contrast: z.number().min(-100).max(100).meta({ format: 'double' }),
    highlights: z.number().min(-100).max(100).meta({ format: 'double' }),
    shadows: z.number().min(-100).max(100).meta({ format: 'double' }),
    whitePoint: z.number().min(-100).max(100).meta({ format: 'double' }),
    blackPoint: z.number().min(-100).max(100).meta({ format: 'double' }),
    saturation: z.number().min(-100).max(100).meta({ format: 'double' }),
    temperature: z.number().min(-100).max(100).meta({ format: 'double' }),
    tint: z.number().min(-100).max(100).meta({ format: 'double' }),
    filter: z
      .string()
      .regex(/^(original|monochrome|warm|cool|soft)$/)
      .describe('Filter: original, monochrome, warm, cool or soft'),
    intensity: z.number().min(0).max(100).meta({ format: 'double' }),
  })
  .strict()
  .meta({ id: 'AdjustParameters' });

export class PhotoRetouchPreviewDto extends createZodDto(
  z.strictObject({ preview: z.base64().min(1).max(380_000).describe('Base64 PNG of the visible crop') }),
) {}

const MirrorParametersSchema = z
  .object({
    axis: MirrorAxisSchema,
  })
  .meta({ id: 'MirrorParameters' });

// TODO: ideally we would use the discriminated union directly in the future not only for type support but also for validation and openapi generation
const __AssetEditActionItemSchema = z.discriminatedUnion('action', [
  z.object({ action: AssetEditActionSchema.extract(['Adjust']), parameters: PhotoAdjustmentsSchema }),
  z.object({ action: AssetEditActionSchema.extract(['Crop']), parameters: CropParametersSchema }),
  z.object({ action: AssetEditActionSchema.extract(['Straighten']), parameters: StraightenParametersSchema }),
  z.object({ action: AssetEditActionSchema.extract(['Rotate']), parameters: RotateParametersSchema }),
  z.object({ action: AssetEditActionSchema.extract(['Mirror']), parameters: MirrorParametersSchema }),
]);

const AssetEditParametersSchema = z
  .union(
    [
      CropParametersSchema,
      RotateParametersSchema,
      MirrorParametersSchema,
      StraightenParametersSchema,
      PhotoAdjustmentsSchema,
    ],
    {
      error: getExpectedKeysByActionMessage,
    },
  )
  .describe('List of edit actions to apply (crop, rotate, mirror, or straighten)');

const actionParameterMap = {
  [AssetEditAction.Adjust]: PhotoAdjustmentsSchema,
  [AssetEditAction.Crop]: CropParametersSchema,
  [AssetEditAction.Straighten]: StraightenParametersSchema,
  [AssetEditAction.Rotate]: RotateParametersSchema,
  [AssetEditAction.Mirror]: MirrorParametersSchema,
} as const;

function getExpectedKeysByActionMessage(): string {
  const expectedByAction = Object.entries(actionParameterMap)
    .map(([action, schema]) => `${action}: [${Object.keys(schema.shape).join(', ')}]`)
    .join('; ');

  return `Invalid parameters for action, expected keys by action: ${expectedByAction}`;
}

function isParametersValidForAction(edit: z.infer<typeof AssetEditActionItemSchema>): boolean {
  return actionParameterMap[edit.action].safeParse(edit.parameters).success;
}

const AssetEditActionItemSchema = z
  .object({
    action: AssetEditActionSchema,
    parameters: AssetEditParametersSchema,
  })
  .superRefine((edit, ctx) => {
    if (!isParametersValidForAction(edit)) {
      ctx.addIssue({
        code: 'custom',
        path: ['parameters'],
        message: `Invalid parameters for action '${edit.action}', expecting keys: ${Object.keys(actionParameterMap[edit.action].shape).join(', ')}`,
      });
    }
  })
  .meta({ id: 'AssetEditActionItemDto' });

export type AssetEditActionItem = z.infer<typeof __AssetEditActionItemSchema>;
export type AssetEditParameters = AssetEditActionItem['parameters'];

function uniqueEditActions(edits: z.infer<typeof AssetEditActionItemSchema>[]): boolean {
  const keys = new Set<string>();
  for (const edit of edits) {
    const key = edit.action === 'mirror' ? `mirror-${JSON.stringify(edit.parameters)}` : edit.action;
    if (keys.has(key)) {
      return false;
    }
    keys.add(key);
  }
  return true;
}

const AssetEditsCreateSchema = z
  .object({
    supportsAdjustments: z.boolean().optional().describe('Client supports versioned photo adjustments'),
    supportsStraighten: z.boolean().optional().describe('Client can preserve and edit fine straightening'),
    edits: z
      .array(AssetEditActionItemSchema)
      .min(1)
      .describe('List of edit actions to apply (crop, rotate, mirror, or straighten)')
      .refine(uniqueEditActions, { error: 'Duplicate edit actions are not allowed' }),
  })
  .meta({ id: 'AssetEditsCreateDto' });

const AssetEditActionItemResponseSchema = AssetEditActionItemSchema.extend({
  id: z.uuidv4().describe('Asset edit ID'),
}).meta({ id: 'AssetEditActionItemResponseDto' });

const AssetEditsResponseSchema = z
  .object({
    assetId: z.uuidv4().describe('Asset ID these edits belong to'),
    edits: z.array(AssetEditActionItemResponseSchema).describe('List of edit actions applied to the asset'),
  })
  .meta({ id: 'AssetEditsResponseDto' });

export class AssetEditActionItemResponseDto extends createZodDto(AssetEditActionItemResponseSchema) {}
export class AssetEditsCreateDto extends createZodDto(AssetEditsCreateSchema) {}
export class AssetEditsResponseDto extends createZodDto(AssetEditsResponseSchema) {}
export type CropParameters = z.infer<typeof CropParametersSchema>;

export class AssetEditsCopyDto extends createZodDto(
  AssetEditsCreateSchema.extend({
    edits: z
      .array(AssetEditActionItemSchema)
      .refine(uniqueEditActions, { error: 'Duplicate edit actions are not allowed' }),
  }).meta({ id: 'AssetEditsCopyDto' }),
) {}

export class AssetEditorCapabilitiesDto extends createZodDto(
  z
    .object({
      supportsAdjustments: z.enum(['true', 'false']).optional(),
    })
    .meta({ id: 'AssetEditorCapabilitiesDto' }),
) {}
