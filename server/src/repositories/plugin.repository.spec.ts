import type { Kysely } from 'kysely';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PluginRepository } from 'src/repositories/plugin.repository.js';
import { DB } from 'src/schema/index.js';
import { getMocks } from 'test/utils.js';

const wasmHeader = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

describe(PluginRepository.name, () => {
  let sut: PluginRepository;

  beforeEach(() => {
    sut = new PluginRepository({} as Kysely<DB>, getMocks().logger as unknown as LoggingRepository);
  });

  describe('load', () => {
    it.each([{ runInWorker: false }, { runInWorker: true }])(
      'should reject an invalid plugin (runInWorker=$runInWorker)',
      async ({ runInWorker }) => {
        const wasmBytes = Buffer.from([...wasmHeader, 0x09, 0x09, 0x09]);

        await expect(sut.load({ key: 'plugin-1', label: 'plugin@1.0.0', wasmBytes }, { runInWorker })).rejects.toThrow(
          'Unable to instantiate plugin: plugin-1',
        );
      },
    );

    it('should load a valid plugin', async () => {
      const wasmBytes = Buffer.from(wasmHeader);

      await expect(sut.load({ key: 'plugin-1', label: 'plugin@1.0.0', wasmBytes }, {})).resolves.toBeUndefined();
    });
  });
});
