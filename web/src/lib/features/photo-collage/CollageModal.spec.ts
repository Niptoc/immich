import { newCollageTheme } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '../../../../../i18n/fr.json';
import CollageModal from './CollageModal.svelte';
import { cleanup, fireEvent, render, screen, waitFor } from './test-dom.ts';

const { api, invalidate } = vi.hoisted(() => ({
  api: {
    open: vi.fn(),
    url: (path: string) => `/collages${path}`,
    start: vi.fn(),
    run: vi.fn(),
    status: vi.fn(),
    rate: vi.fn(),
    addResource: vi.fn(),
    saveTheme: vi.fn(),
  },
  invalidate: vi.fn(),
}));
vi.mock('@immich/sdk', async (original) => ({ ...(await original<object>()), collageApi: api }));
vi.mock('#lib/managers/auth-manager.svelte.ts', () => ({ authManager: { user: { id: 'owner', isAdmin: false } } }));
vi.mock('$app/navigation', async () => ({
  ...(await import('#test/unit/mocks/app-navigation.ts')),
  goto: vi.fn(),
  invalidateAll: invalidate,
}));

beforeEach(async () => {
  vi.clearAllMocks();
  sessionStorage.clear();
  addMessages('fr', fr);
  await init({ initialLocale: 'fr', fallbackLocale: 'fr' });
  URL.createObjectURL = vi.fn(() => 'blob:original');
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['original'], { type: 'image/png' })) }),
  );
  const definition = newCollageTheme(1);
  api.open.mockResolvedValue({
    generatedAt: new Date().toISOString(),
    periodStart: new Date().toISOString(),
    sources: [{ id: 'photo', name: 'original.jpg', width: 6000, height: 4000 }],
    themes: [
      {
        id: 'theme',
        revisionId: 'revision',
        ownerId: 'owner',
        published: false,
        definition,
        uses: 0,
        weeklyUses: 0,
        rating: 0,
        group: 'other',
      },
    ],
  });
  api.start.mockImplementation((id: string) => Promise.resolve({ id, status: 'pending', progress: 0 }));
  api.run.mockImplementation((id: string) =>
    Promise.resolve({ id, status: 'complete', progress: 100, assetId: 'created' }),
  );
  api.status.mockResolvedValue({ id: 'interrupted', status: 'failed', progress: 5, error: 'Previous rendering error' });
  invalidate.mockResolvedValue(undefined);
  api.rate.mockResolvedValue(undefined);
  api.addResource.mockReset().mockImplementation(() => Promise.resolve({ id: crypto.randomUUID() }));
  api.saveTheme.mockImplementation((definition: object) =>
    Promise.resolve({
      id: 'theme',
      revisionId: 'saved-revision',
      ownerId: 'owner',
      published: false,
      definition,
      rating: 0,
      uses: 0,
      weeklyUses: 0,
      group: 'other',
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('independent collage saving', () => {
  it('rates a theme and clears a previous rating error after a successful retry', async () => {
    const { baseElement } = await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
    const star = await screen.findByRole('button', { name: '4/5', exact: true });
    await waitFor(() => expect((star as HTMLButtonElement).disabled).toBe(false));
    const initialIcon = star.querySelector('path')?.getAttribute('d');
    api.rate.mockRejectedValueOnce(new Error('Expected a JSON response'));
    await fireEvent.click(star);
    await waitFor(() =>
      expect(baseElement.querySelector(':scope .collage > [role="alert"]')?.textContent).toContain(
        'Expected a JSON response',
      ),
    );
    await fireEvent.click(star);
    await waitFor(() => expect(baseElement.querySelector(':scope .collage > [role="alert"]')).toBeNull());
    expect(api.rate).toHaveBeenLastCalledWith('theme', 4);
    expect(star.querySelector('path')?.getAttribute('d')).not.toBe(initialIcon);
  });
  it('defaults to fill for newly added photos', async () => {
    await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
    const save = await screen.findByRole('button', { name: 'Enregistrer comme nouvelle photo' });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('checkbox', { name: /vérifié.*cadrages/ })).toBeNull();
    await fireEvent.click(save);
    await waitFor(() => expect(api.run).toHaveBeenCalledTimes(1));
    expect(api.start.mock.calls[0][1].photos[0]).toMatchObject({
      fit: 'cover',
      zoom: 1,
      positionX: 0.5,
      positionY: 0.5,
    });
    await screen.findByRole('button', { name: 'Ouvrir la nouvelle photo' });
    // Since v4 the global setup's $app/navigation mock wins over this file's, so invalidateAll cannot be
    // observed here. The completed branch clears the resumable operation right before refreshing the page.
    await waitFor(() => expect(sessionStorage.getItem(`immich.collage.operation:${location.origin}:owner`)).toBeNull());
  });
  it('resets to fill after explicitly choosing the entire image', async () => {
    await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
    const whole = await screen.findByRole('button', { name: 'Image entière', exact: true });
    await waitFor(() => expect((whole as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(whole);
    await fireEvent.click(screen.getByRole('button', { name: 'Réinitialiser le cadrage' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Enregistrer comme nouvelle photo' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
    expect(api.start.mock.calls[0][1].photos[0]).toMatchObject({ fit: 'cover', zoom: 1, rotation: 0 });
  });
  it('resumes the existing failed operation without creating another collage', async () => {
    sessionStorage.setItem(`immich.collage.operation:${location.origin}:owner`, 'interrupted');
    await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
    const resume = await screen.findByRole('button', { name: 'Reprendre l’enregistrement' });
    await waitFor(() => expect((resume as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(resume);
    await screen.findByRole('button', { name: 'Ouvrir la nouvelle photo' });
    expect(api.run).toHaveBeenCalledWith('interrupted');
    expect(api.start).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(`immich.collage.operation:${location.origin}:owner`)).toBeNull();
  });
});

describe('collage adaptation, removal and borders', () => {
  async function openPhotos(count = 3) {
    const catalog = await api.open();
    catalog.sources = Array.from({ length: count }, (_, i) => ({
      id: `photo-${i}`,
      name: `photo-${i}.jpg`,
      width: 6000,
      height: 4000,
    }));
    catalog.themes[0].definition = newCollageTheme(6);
    api.open.mockResolvedValue(catalog);
    const result = await render(CollageModal, {
      ids: catalog.sources.map((s: { id: string }) => s.id),
      onClose: vi.fn(),
    });
    const save = await screen.findByRole('button', { name: 'Enregistrer comme nouvelle photo' });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    return { ...result, container: result.baseElement, save };
  }
  it('adapts the live theme preview and document to the selected count', async () => {
    const { container, save } = await openPhotos();
    expect(container.querySelectorAll(':scope .board [data-collage-frame]')).toHaveLength(3);
    expect(container.querySelectorAll(':scope .theme-preview clipPath')).toHaveLength(3);
    await fireEvent.click(save);
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
    expect(api.start.mock.calls[0][1].theme.frames).toHaveLength(3);
    expect(api.start.mock.calls[0][1].photos).toHaveLength(3);
  });
  it('allows removing the last photo, blocks saving an empty collage and restores the crop with undo', async () => {
    const { container, save } = await openPhotos(1);
    await fireEvent.click(screen.getByRole('button', { name: 'Agrandir le zoom' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Retirer cette photo de la sélection · photo-0.jpg' }));
    expect(container.querySelectorAll(':scope .board [data-collage-frame]')).toHaveLength(0);
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: fr.undo, exact: true }));
    expect(container.querySelectorAll(':scope .board [data-collage-frame]')).toHaveLength(1);
    expect((save as HTMLButtonElement).disabled).toBe(false);
    await fireEvent.click(save);
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
    expect(api.start.mock.calls[0][1].photos[0]).toMatchObject({ assetId: 'photo-0', zoom: 1.1 });
  });
  it('reflows after deletion and undo restores the exact prior layout and selection', async () => {
    const { container } = await openPhotos();
    const geometry = () =>
      [...container.querySelectorAll(':scope .board [data-collage-frame]')].map((f) => f.getAttribute('style'));
    const original = geometry();
    await fireEvent.click(screen.getByRole('button', { name: 'Retirer cette photo de la sélection · photo-1.jpg' }));
    expect(container.querySelectorAll(':scope .board [data-collage-frame]')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retirer cette photo de la sélection · photo-1.jpg' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: fr.undo, exact: true }));
    expect(geometry()).toEqual(original);
    expect(screen.getByRole('button', { name: 'Retirer cette photo de la sélection · photo-1.jpg' })).toBeDefined();
  });
  it('pauses adaptation after a manual frame move and preserves other frames on deletion', async () => {
    const { container } = await openPhotos();
    await fireEvent.click(screen.getByRole('button', { name: 'Modifier le thème', exact: true }));
    const frame = container.querySelector(':scope .board [data-collage-frame]')!;
    await fireEvent.keyDown(frame, { key: 'ArrowRight' });
    expect((screen.getByRole('checkbox', { name: 'Mise en page adaptative' }) as HTMLInputElement).checked).toBe(false);
    const surviving = frame.getAttribute('style');
    await fireEvent.click(screen.getByRole('button', { name: 'Terminer', exact: true }));
    await fireEvent.click(screen.getByRole('button', { name: 'Retirer cette photo de la sélection · photo-1.jpg' }));
    expect(container.querySelector(':scope .board [data-collage-frame]')!.getAttribute('style')).toBe(surviving);
    await fireEvent.click(screen.getByRole('button', { name: 'Enregistrer comme nouvelle photo' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
    expect(api.start.mock.calls[0][1].theme.adaptation.enabled).toBe(false);
  });
  it('applies borders to all photos and keeps them on reflow and in the saved document', async () => {
    const { save } = await openPhotos();
    const color = screen.getByLabelText('Couleur hexadécimale');
    await fireEvent.change(color, { target: { value: '#123456' } });
    const width = screen.getByRole('slider', { name: /Épaisseur/ });
    await fireEvent.input(width, { target: { value: '25' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Appliquer à toutes les photos' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Retirer cette photo de la sélection · photo-1.jpg' }));
    await fireEvent.click(save);
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));
    const doc = api.start.mock.calls[0][1];
    expect(doc.theme.photoBorder).toEqual({ color: '#123456', width: 25 });
    expect(doc.theme.frames).toHaveLength(2);
    expect(
      doc.theme.frames.every(
        (f: { border: object }) => JSON.stringify(f.border) === JSON.stringify(doc.theme.photoBorder),
      ),
    ).toBe(true);
  });
});
