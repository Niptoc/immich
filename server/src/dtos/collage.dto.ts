import { collageLayoutIds } from '@immich/sdk';
import { createZodDto } from '@immich/nestjs-standard-schema/zod';
import z from 'zod';

const finite = z.number().finite().meta({ format: 'double' });
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const color = z.string().regex(/^#[\da-f]{6}$/i);
const border = z.strictObject({ color, width: finite.min(0).max(100) });
const layout = z.enum(collageLayoutIds);
// Built-in backgrounds use stable UUID v5; personal uploads use UUID v4.
export class CollageBackgroundImageParamDto extends createZodDto(z.object({ id: z.uuid() })) {}
export const CollageFrameSchema = z.strictObject({
  id,
  x: finite.min(-1).max(1),
  y: finite.min(-1).max(1),
  width: finite.min(0.04).max(1),
  height: finite.min(0.04).max(1),
  rotation: finite.min(-180).max(180),
  z: z.int().min(0).max(1000),
  border: border.optional(),
});
export const CollageLayerSchema = z.strictObject({
  id,
  type: z.enum(['text', 'sticker']),
  x: finite.min(0).max(1),
  y: finite.min(0).max(1),
  width: finite.min(0.01).max(1),
  height: finite.min(0.01).max(1),
  rotation: finite.min(-180).max(180),
  z: z.int().min(0).max(1000),
  text: z.string().max(2000),
  font: z.enum(['DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono']),
  size: finite.min(12).max(1200),
  color,
  bold: z.boolean(),
  italic: z.boolean(),
  underline: z.boolean(),
  align: z.enum(['left', 'center', 'right']),
  stickerId: id.optional(),
});
export const CollageThemeSchema = z
  .strictObject({
    version: z.literal(1).meta({ type: 'integer' }),
    name: z.string().trim().min(1).max(100),
    width: z.int().min(600).max(8000),
    height: z.int().min(600).max(8000),
    format: z.enum(['jpeg', 'png']),
    layout: z.enum([...collageLayoutIds, 'free']),
    adaptation: z.strictObject({ enabled: z.boolean(), layout }).optional(),
    photoBorder: border.optional(),
    marginMm: finite.min(0).max(20).meta({ format: 'double' }),
    gapMm: finite.min(0).max(8).meta({ format: 'double' }),
    background: z.strictObject({ color, resourceId: z.uuid().optional(), fit: z.enum(['cover', 'contain', 'repeat']) }),
    frames: z.array(CollageFrameSchema).max(10),
    layers: z.array(CollageLayerSchema).max(40),
  })
  .superRefine((t, ctx) => {
    if (t.width * t.height > 32_000_000) ctx.addIssue({ code: 'custom', message: '32 mégapixels maximum.' });
    const ids = [...t.frames, ...t.layers].map((x) => x.id);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Identifiants de calques répétés.' });
    for (const f of t.frames) {
      const a = (f.rotation * Math.PI) / 180,
        ratio = t.height / t.width;
      const bw = Math.abs(Math.cos(a)) * f.width + Math.abs(Math.sin(a)) * f.height * ratio,
        bh = (Math.abs(Math.sin(a)) * f.width) / ratio + Math.abs(Math.cos(a)) * f.height;
      if (
        f.x + f.width / 2 - bw / 2 < -1e-5 ||
        f.y + f.height / 2 - bh / 2 < -1e-5 ||
        f.x + f.width / 2 + bw / 2 > 1.00001 ||
        f.y + f.height / 2 + bh / 2 > 1.00001
      )
        ctx.addIssue({ code: 'custom', message: 'Un cadre sort du collage.' });
    }
  })
  .meta({ id: 'CollageThemeDefinition' });
const PhotoSchema = z.strictObject({
  frameId: id,
  assetId: z.uuid(),
  zoom: finite.min(1).max(8),
  rotation: finite.min(-180).max(180),
  positionX: finite.min(0).max(1),
  positionY: finite.min(0).max(1),
  fit: z.enum(['contain', 'cover']).optional(),
});
export const CollageDocumentSchema = z
  .strictObject({
    themeId: z.uuid(),
    revisionId: z.uuid(),
    theme: CollageThemeSchema,
    photos: z.array(PhotoSchema).min(1).max(10),
  })
  .superRefine((doc, ctx) => {
    const frameIds = new Set(doc.photos.map((p) => p.frameId)),
      assetIds = new Set(doc.photos.map((p) => p.assetId));
    if (
      frameIds.size !== doc.photos.length ||
      assetIds.size !== doc.photos.length ||
      frameIds.size !== doc.theme.frames.length ||
      doc.theme.frames.some((f) => !frameIds.has(f.id))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Chaque photo doit occuper un cadre distinct et tous les cadres doivent être remplis.',
      });
  });
export class CollageOpenDto extends createZodDto(
  z
    .strictObject({ assetIds: z.array(z.uuid()).min(1).max(10) })
    .refine((v) => new Set(v.assetIds).size === v.assetIds.length, 'Photos répétées.')
    .meta({ id: 'CollageOpenDto' }),
) {}
export class CollageThemeSaveDto extends createZodDto(
  z
    .strictObject({ definition: CollageThemeSchema, expectedRevision: z.uuid().optional() })
    .meta({ id: 'CollageThemeSaveDto' }),
) {}
export class CollageRatingDto extends createZodDto(
  z.strictObject({ rating: z.int().min(0).max(5) }).meta({ id: 'CollageRatingDto' }),
) {}
export class CollagePublishDto extends createZodDto(
  z.strictObject({ published: z.boolean() }).meta({ id: 'CollagePublishDto' }),
) {}
export class CollageResourceDto extends createZodDto(
  z
    .strictObject({
      name: z.string().trim().min(1).max(100).optional(),
      data: z
        .string()
        .max(11_200_000)
        .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/),
    })
    .meta({ id: 'CollageResourceDto' }),
) {}
export class CollageStartDto extends createZodDto(
  z
    .strictObject({
      id: z.uuid(),
      document: CollageDocumentSchema,
      checkedCrops: z.boolean().optional(),
      acceptedWarnings: z.boolean(),
    })
    .meta({ id: 'CollageStartDto' }),
) {}
export class CollageImportDto extends createZodDto(
  z
    .strictObject({
      version: z.literal(1).meta({ type: 'integer' }),
      definition: CollageThemeSchema,
      resources: z
        .array(
          z.strictObject({
            id: z.uuid(),
            data: z
              .string()
              .max(11_200_000)
              .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/),
          }),
        )
        .max(1),
    })
    .meta({ id: 'CollageImportDto' }),
) {}

const ThemeItem = z.object({
  id: z.uuid(),
  ownerId: z.uuid(),
  revisionId: z.uuid(),
  published: z.boolean(),
  definition: CollageThemeSchema,
  rating: z.int(),
  uses: z.coerce.number().int(),
  weeklyUses: z.coerce.number().int(),
  group: z.enum(['personal', 'weekly', 'other']),
});
export class CollageThemeResponseDto extends createZodDto(ThemeItem.meta({ id: 'CollageThemeResponseDto' })) {}
export class CollageCatalogResponseDto extends createZodDto(
  z
    .object({
      generatedAt: z.string(),
      periodStart: z.string(),
      sources: z.array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          width: z.int(),
          height: z.int(),
          focus: z
            .object({
              x: finite.min(0).max(1),
              y: finite.min(0).max(1),
              width: finite.min(0).max(1),
              height: finite.min(0).max(1),
            })
            .optional(),
        }),
      ),
      themes: z.array(ThemeItem),
    })
    .meta({ id: 'CollageCatalogResponseDto' }),
) {}
export class CollageOperationResponseDto extends createZodDto(
  z
    .object({
      id: z.uuid(),
      status: z.enum(['pending', 'rendering', 'tagging', 'complete', 'cancelled', 'failed']),
      assetId: z.uuid().nullable(),
      error: z.string().nullable(),
      progress: z.int(),
    })
    .meta({ id: 'CollageOperationResponseDto' }),
) {}
export class CollageResourceResponseDto extends createZodDto(
  z.object({ id: z.uuid() }).meta({ id: 'CollageResourceResponseDto' }),
) {}
export class CollageBackgroundNameDto extends createZodDto(
  z.strictObject({ name: z.string().trim().min(1).max(100) }).meta({ id: 'CollageBackgroundNameDto' }),
) {}
export class CollageBackgroundResponseDto extends createZodDto(
  z
    .object({
      id: z.uuid(),
      name: z.string(),
      category: z.string(),
      scope: z.enum(['shared', 'private']),
      builtin: z.string().nullable(),
      inUse: z.boolean(),
    })
    .meta({ id: 'CollageBackgroundResponseDto' }),
) {}
