import { collageApi, defaults, jsonOnly } from '@immich/sdk';
import request from 'supertest';
import { CollageController } from 'src/controllers/collage.controller.js';
import { CollageService } from 'src/services/collage.service.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup } from 'test/utils.js';

describe('collage theme rating HTTP contract', () => {
  let ctx: ControllerContext;
  const service = { rate: vi.fn() };
  const auth = factory.auth();
  const previousFetch = defaults.fetch;
  const previousBaseUrl = defaults.baseUrl;
  const themeId = factory.uuid();
  beforeAll(async () => {
    ctx = await controllerSetup(CollageController, [{ provide: CollageService, useValue: service }]);
    return () => ctx.close();
  });
  beforeEach(() => {
    ctx.reset();
    ctx.authenticate.mockResolvedValue(auth);
    service.rate.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => {
    defaults.fetch = previousFetch;
    defaults.baseUrl = previousBaseUrl;
  });
  it.each([0, 4, 5])('accepts %i stars with an empty 204 response through the real JSON-only SDK', async (rating) => {
    defaults.baseUrl = 'http://controller';
    defaults.fetch = jsonOnly(async (url, options) => {
      const result = await request(ctx.getHttpServer())
        .put(new URL(String(url)).pathname)
        .send(JSON.parse(String(options?.body)));
      expect(result.status).toBe(204);
      expect(result.text).toBe('');
      expect(result.headers['content-type']).toBeUndefined();
      return new Response(null, { status: result.status });
    });
    await expect(collageApi.rate(themeId, rating)).resolves.toBeUndefined();
    expect(service.rate).toHaveBeenCalledExactlyOnceWith(auth, themeId, rating);
  });
  it.each([-1, 6, 4.5])('rejects an invalid rating %s without writing it', async (rating) => {
    await request(ctx.getHttpServer()).put(`/collages/themes/${themeId}/rating`).send({ rating }).expect(400);
    expect(service.rate).not.toHaveBeenCalled();
  });
});
