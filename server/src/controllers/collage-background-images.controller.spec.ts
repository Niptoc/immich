import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import request from 'supertest';
import { CollageController } from 'src/controllers/collage.controller.js';
import { CollageService } from 'src/services/collage.service.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup } from 'test/utils.js';

describe('collage background image loading', () => {
  let ctx: ControllerContext;
  let png: Buffer, webp: Buffer;
  const service = { resourceBytes: vi.fn(), backgroundPreview: vi.fn() };
  const auth = factory.auth();
  // Same stable version-5 identifier as the built-in background initializer.
  const digest = createHash('sha256').update('collage-background:16-dunes-et-graminees').digest('hex');
  const sharedId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  beforeAll(async () => {
    png = await sharp({ create: { width: 120, height: 90, channels: 3, background: '#d6b981' } })
      .png()
      .toBuffer();
    webp = await sharp(png).webp().toBuffer();
    ctx = await controllerSetup(CollageController, [{ provide: CollageService, useValue: service }]);
    return () => ctx.close();
  });
  beforeEach(() => {
    ctx.reset();
    ctx.authenticate.mockResolvedValue(auth);
    service.resourceBytes.mockReset().mockResolvedValue(png);
    service.backgroundPreview.mockReset().mockResolvedValue(webp);
  });
  it.each([
    ['shared UUID v5', sharedId],
    ['personal UUID v4', randomUUID()],
  ])('loads a decodable background thumbnail for %s', async (_name, id) => {
    const response = await request(ctx.getHttpServer()).get(`/collages/backgrounds/${id}/preview`).expect(200);
    expect(response.headers['content-type']).toContain('image/webp');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body).toEqual(webp);
    const metadata = await sharp(response.body).metadata();
    expect(metadata.format).toBe('webp');
    expect(service.backgroundPreview).toHaveBeenCalledWith(auth, id);
  });
  it.each([
    ['shared UUID v5', sharedId],
    ['personal UUID v4', randomUUID()],
  ])('loads the original selected background for %s', async (_name, id) => {
    const response = await request(ctx.getHttpServer()).get(`/collages/resources/${id}`).expect(200);
    expect(response.headers['content-type']).toContain('image/png');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body).toEqual(png);
    expect(await sharp(response.body).metadata()).toMatchObject({ format: 'png', width: 120, height: 90 });
    expect(service.resourceBytes).toHaveBeenCalledWith(auth, id);
  });
  it.each(['/collages/backgrounds/not-a-uuid/preview', '/collages/resources/not-a-uuid'])(
    'still rejects malformed identifiers for %s',
    async (url) => {
      await request(ctx.getHttpServer()).get(url).expect(400);
      expect(service.resourceBytes).not.toHaveBeenCalled();
      expect(service.backgroundPreview).not.toHaveBeenCalled();
    },
  );
});
