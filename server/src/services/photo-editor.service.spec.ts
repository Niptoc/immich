import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto.js';
import { AssetEditAction, AssetEditsCopyDto, AssetEditsCreateDto } from 'src/dtos/editing.dto.js';
import { Permission } from 'src/enum.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetService } from 'src/services/asset.service.js';
import { PhotoEditorService, editedFilename } from 'src/services/photo-editor.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { UserFactory } from 'test/factories/user.factory.js';
import { getForAsset } from 'test/mappers.js';
import { newTestService } from 'test/utils.js';

function setup() {
  const { sut: editor, mocks } = newTestService(AssetService);
  const { sut: media } = newTestService(AssetMediaService);
  const auth = AuthFactory.create();
  const source = AssetFactory.from({ ownerId: auth.user.id, originalFileName: 'vacances.jpg' })
    .exif({
      exifImageWidth: 4000,
      exifImageHeight: 3000,
      description: 'Souvenir',
      latitude: 48.8,
      longitude: 2.3,
    })
    .build();
  mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([source.id]));
  if (!source.exifInfo) throw new Error('Test photo requires EXIF');
  mocks.asset.getForEdit.mockResolvedValue({ ...source, ...source.exifInfo });
  mocks.asset.getById.mockResolvedValue(getForAsset(source));
  mocks.asset.getMetadata.mockResolvedValue([{ key: 'caption', value: { title: 'Voyage' }, updatedAt: new Date() }]);
  mocks.media.renderEditedCopy.mockResolvedValue({ width: 4000, height: 3000 });
  mocks.media.writeExif.mockResolvedValue(true);
  mocks.storage.readFile.mockResolvedValue(Buffer.from('rendered'));
  mocks.storage.unlink.mockResolvedValue();
  mocks.user.get.mockResolvedValue(UserFactory.create({ id: auth.user.id }));
  const upload = vitest
    .spyOn(media, 'uploadAsset')
    .mockResolvedValue({ id: 'new-photo', status: AssetMediaStatus.CREATED });
  const dependencies = [mocks.asset, mocks.access, mocks.media, mocks.storage, mocks.user, mocks.tag, media, editor];
  // Repository mocks expose public methods without the private database fields.
  const sut = new PhotoEditorService(...(dependencies as unknown as ConstructorParameters<typeof PhotoEditorService>));
  return { sut, auth, source, mocks, upload };
}

describe('edited photo copies', () => {
  it.each([
    ['vacances.jpg', 'vacances-edited.jpg'],
    ['portrait.famille.jpeg', 'portrait.famille-edited.jpeg'],
    ['PHOTO.JPG', 'PHOTO-edited.JPG'],
    ['scan.raw', 'scan-edited.jpg'],
    ['photo', 'photo-edited.jpg'],
    ['photo-edited.png', 'photo-edited-edited.png'],
  ])('names %s as %s', (source, expected) => expect(editedFilename(source)).toBe(expected));

  it('validates fractional straightening, rejects invalid angles and preserves quarter-turn validation', () => {
    for (const angle of [-45, -12.3, 0, 3.4, 45]) {
      expect(
        AssetEditsCreateDto.schema.safeParse({ edits: [{ action: 'straighten', parameters: { angle } }] }).success,
      ).toBe(true);
    }
    for (const angle of [-45.1, 45.1, NaN, Infinity]) {
      expect(
        AssetEditsCopyDto.schema.safeParse({ edits: [{ action: 'straighten', parameters: { angle } }] }).success,
      ).toBe(false);
    }
    expect(AssetEditsCopyDto.schema.safeParse({ edits: [] }).success).toBe(true);
    expect(
      AssetEditsCreateDto.schema.safeParse({ edits: [{ action: 'rotate', parameters: { angle: 4.5 } }] }).success,
    ).toBe(false);
    expect(
      AssetEditsCopyDto.schema.safeParse({
        edits: [1, 2].map(() => ({ action: 'straighten', parameters: { angle: 5 } })),
      }).success,
    ).toBe(false);
  });

  it('uploads independent copies with source metadata and never writes edits to the source', async () => {
    const { sut, auth, source, mocks, upload } = setup();
    const edits = [{ action: AssetEditAction.Straighten, parameters: { angle: 12.3 } }];
    await sut.saveCopy(auth, source.id, { edits });
    await sut.saveCopy(auth, source.id, { edits });
    expect(upload).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        filename: 'vacances-edited.jpg',
        fileCreatedAt: source.fileCreatedAt,
        metadata: [{ key: 'caption', value: { title: 'Voyage' } }],
      }),
      expect.anything(),
    );
    expect(mocks.media.copyPhotoMetadata).toHaveBeenCalledWith(source.originalPath, expect.any(String), undefined);
    expect(mocks.media.writeExif).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Souvenir', latitude: 48.8, orientation: '1' }),
      expect.any(String),
    );
    expect(upload.mock.calls[0][2].originalPath).not.toBe(upload.mock.calls[1][2].originalPath);
    expect(mocks.assetEdit.replaceAll).not.toHaveBeenCalled();
    expect(mocks.storage.unlink).not.toHaveBeenCalled();
  });

  it('keeps a created copy when its tags cannot be copied, instead of hard-deleting it', async () => {
    const { sut, auth, source, mocks, upload } = setup();
    mocks.asset.getById.mockResolvedValue({ ...getForAsset(source), tags: [{ id: 'tag-1' }] } as never);
    mocks.tag.upsertAssetIds.mockRejectedValue(new Error('database busy'));
    await expect(sut.saveCopy(auth, source.id, { edits: [] })).resolves.toMatchObject({ id: 'new-photo' });
    expect(upload).toHaveBeenCalledOnce();
    expect(mocks.asset.remove).not.toHaveBeenCalled();
    expect(mocks.storage.unlink).not.toHaveBeenCalled();
  });

  it('cleans a failed render and does not create a photo or alter the source', async () => {
    const { sut, auth, source, mocks, upload } = setup();
    mocks.media.renderEditedCopy.mockRejectedValue(new Error('render failed'));
    await expect(sut.saveCopy(auth, source.id, { edits: [] })).rejects.toThrow('render failed');
    expect(upload).not.toHaveBeenCalled();
    expect(mocks.storage.unlink).toHaveBeenCalledOnce();
    expect(mocks.asset.remove).not.toHaveBeenCalled();
  });

  it('rejects editing another user’s photo before rendering or uploading', async () => {
    const { sut, auth, source, mocks, upload } = setup();
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
    await expect(sut.saveCopy(auth, source.id, { edits: [] })).rejects.toThrow(BadRequestException);
    expect(mocks.media.renderEditedCopy).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('requires editing permission as well as upload permission on API keys', async () => {
    const { sut, auth, source, mocks } = setup();
    auth.apiKey = { id: 'upload-only-key', permissions: [Permission.AssetUpload] };
    await expect(sut.saveCopy(auth, source.id, { edits: [] })).rejects.toThrow(ForbiddenException);
    expect(mocks.media.renderEditedCopy).not.toHaveBeenCalled();
  });
});
