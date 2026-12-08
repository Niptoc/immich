import { ForbiddenException } from '@nestjs/common';
import request from 'supertest';
import { CollageController } from 'src/controllers/collage.controller.js';
import { CollageService } from 'src/services/collage.service.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup } from 'test/utils.js';

describe('new collage background HTTP contract', () => {
  let ctx: ControllerContext;
  const service = {
    backgrounds: vi.fn(),
    renameBackground: vi.fn(),
    removeBackground: vi.fn(),
    publishBackground: vi.fn(),
    backgroundPreview: vi.fn(),
  };
  const id = factory.uuid(),
    auth = factory.auth();
  const item = { id, name: 'Personnel', category: 'personal', scope: 'private', builtin: null, inUse: false };
  beforeAll(async () => {
    ctx = await controllerSetup(CollageController, [{ provide: CollageService, useValue: service }]);
    return () => ctx.close();
  });
  beforeEach(() => {
    ctx.reset();
    ctx.authenticate.mockResolvedValue(auth);
    for (const method of Object.values(service)) method.mockReset();
    service.backgrounds.mockResolvedValue([item]);
    service.publishBackground.mockResolvedValue({ ...item, scope: 'shared' });
  });
  it('lists JSON metadata with private no-store caching', async () => {
    const response = await request(ctx.getHttpServer()).get('/collages/backgrounds').expect(200);
    expect(response.body).toEqual([item]);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(service.backgrounds).toHaveBeenCalledWith(auth);
  });
  it('renames with a trimmed name and returns an empty 204 response', async () => {
    const response = await request(ctx.getHttpServer())
      .put(`/collages/backgrounds/${id}`)
      .send({ name: '  Fleurs  ' })
      .expect(204);
    expect(response.text).toBe('');
    expect(service.renameBackground).toHaveBeenCalledWith(auth, id, 'Fleurs');
  });
  it.each(['', ' '.repeat(3), 'x'.repeat(101)])('rejects invalid background names', async (name) => {
    await request(ctx.getHttpServer()).put(`/collages/backgrounds/${id}`).send({ name }).expect(400);
    expect(service.renameBackground).not.toHaveBeenCalled();
  });
  it('rejects an invalid resource identifier before accessing storage', async () => {
    await request(ctx.getHttpServer()).delete('/collages/backgrounds/not-a-uuid').expect(400);
    expect(service.removeBackground).not.toHaveBeenCalled();
  });
  it('removes a background with the SDK-compatible empty 204 contract', async () => {
    await request(ctx.getHttpServer()).delete(`/collages/backgrounds/${id}`).expect(204);
    expect(service.removeBackground).toHaveBeenCalledWith(auth, id);
  });
  it('denies publication to a non-administrator before calling the service', async () => {
    ctx.authenticate.mockImplementation(({ metadata }) => {
      expect(metadata.adminRoute).toBe(true);
      return Promise.reject(new ForbiddenException());
    });
    await request(ctx.getHttpServer()).post(`/collages/backgrounds/${id}/publication`).expect(403);
    expect(service.publishBackground).not.toHaveBeenCalled();
  });
  it('returns the common-copy metadata to an administrator', async () => {
    const admin = { ...auth, user: { ...auth.user, isAdmin: true } };
    ctx.authenticate.mockResolvedValue(admin);
    const response = await request(ctx.getHttpServer()).post(`/collages/backgrounds/${id}/publication`).expect(201);
    expect(response.body.scope).toBe('shared');
    expect(service.publishBackground).toHaveBeenCalledWith(admin, id);
  });
  it('serves a private preview as an image without JSON decoding', async () => {
    service.backgroundPreview.mockResolvedValue(Buffer.from('webp-preview'));
    const response = await request(ctx.getHttpServer()).get(`/collages/backgrounds/${id}/preview`).expect(200);
    expect(response.headers['content-type']).toContain('image/webp');
    expect(response.headers['cache-control']).toBe('private, no-store');
  });
});
