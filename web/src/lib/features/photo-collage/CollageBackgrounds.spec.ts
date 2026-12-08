import { collageBuiltInBackgrounds, newCollageTheme, type CollageBackgroundItem } from '@immich/sdk';
import { addMessages, init } from 'svelte-i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '../../../../../i18n/fr.json';
import CollageModal from './CollageModal.svelte';
import { cleanup, fireEvent, render, screen, waitFor, within } from './test-dom.ts';

const { api, user } = vi.hoisted(() => ({
  api: {
    open: vi.fn(),
    backgrounds: vi.fn(),
    addResource: vi.fn(),
    renameBackground: vi.fn(),
    removeBackground: vi.fn(),
    publishBackground: vi.fn(),
    saveTheme: vi.fn(),
    start: vi.fn(),
    run: vi.fn(),
    publish: vi.fn(),
    url: (path: string) => `/collages${path}`,
  },
  user: { id: 'owner', isAdmin: false },
}));
vi.mock('@immich/sdk', async (original) => ({ ...(await original<object>()), collageApi: api }));
vi.mock('#lib/managers/auth-manager.svelte.ts', () => ({ authManager: { user } }));
vi.mock('$app/navigation', async () => ({
  ...(await import('#test/unit/mocks/app-navigation.ts')),
  goto: vi.fn(),
  invalidateAll: vi.fn(),
}));
let items: CollageBackgroundItem[];
const privateItem = (id: string, inUse = false): CollageBackgroundItem => ({
  id,
  name: id,
  category: 'personal',
  scope: 'private',
  builtin: null,
  inUse,
});
beforeEach(async () => {
  vi.clearAllMocks();
  sessionStorage.clear();
  user.isAdmin = false;
  addMessages('fr', fr);
  await init({ initialLocale: 'fr', fallbackLocale: 'fr' });
  URL.createObjectURL = vi.fn(() => 'blob:original');
  URL.revokeObjectURL = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['photo'])) }));
  items = collageBuiltInBackgrounds.map((b, i) => ({
    id: `shared-${i}`,
    name: b.name,
    category: b.category,
    scope: 'shared',
    builtin: b.id,
    inUse: false,
  }));
  const theme = {
    id: 'theme',
    revisionId: 'revision',
    ownerId: 'owner',
    published: false,
    definition: newCollageTheme(1),
    uses: 0,
    weeklyUses: 0,
    rating: 0,
    group: 'other',
  };
  api.open.mockResolvedValue({
    themes: [theme],
    sources: [{ id: 'photo', name: 'original.jpg', width: 6000, height: 4000 }],
  });
  api.backgrounds.mockImplementation(() => Promise.resolve(structuredClone(items)));
  api.addResource.mockImplementation(() => {
    items.push(privateItem('uploaded'));
    return Promise.resolve({ id: 'uploaded' });
  });
  api.renameBackground.mockImplementation((id: string, name: string) => {
    items.find((i) => i.id === id)!.name = name;
    return Promise.resolve();
  });
  api.removeBackground.mockImplementation((id: string) => {
    items = items.filter((i) => i.id !== id);
    return Promise.resolve();
  });
  api.publishBackground.mockImplementation((id: string) => {
    const copy = { ...items.find((i) => i.id === id)!, id: 'published-copy', scope: 'shared' as const };
    items.push(copy);
    return Promise.resolve(copy);
  });
  api.saveTheme.mockImplementation((definition: object) =>
    Promise.resolve({
      ...theme,
      definition,
      revisionId: 'saved-revision',
    }),
  );
  api.start.mockImplementation((id: string) => Promise.resolve({ id, status: 'pending', progress: 0 }));
  api.run.mockImplementation((id: string) =>
    Promise.resolve({ id, status: 'complete', progress: 100, assetId: 'created' }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
async function openLibrary() {
  const result = await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
  const button = await screen.findByRole('button', { name: 'Fonds', exact: true });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  await fireEvent.click(button);
  const library = await screen.findByRole('region', { name: 'Fonds proposés' });
  await waitFor(() => expect(api.backgrounds).toHaveBeenCalledOnce());
  return { ...result, library };
}
async function privateLibrary() {
  const result = await openLibrary();
  await fireEvent.click(screen.getByRole('button', { name: 'Mes fonds', exact: true }));
  return result;
}
describe('new server-backed background library', () => {
  it('exposes the fifth tab outside theme editing, 16 lazy previews, categories and personal scope', async () => {
    items.push(privateItem('Personnel'));
    const { library } = await openLibrary();
    await waitFor(() => expect(library.querySelectorAll(':scope .background-choice')).toHaveLength(16));
    for (const image of library.querySelectorAll(':scope img')) {
      expect(image.getAttribute('src')).toMatch(/^\/collages\/backgrounds\/shared-\d+\/preview$/);
      expect(image.getAttribute('loading')).toBe('lazy');
    }
    await fireEvent.change(screen.getByRole('combobox', { name: 'Catégorie du fond' }), {
      target: { value: 'flower' },
    });
    expect(library.querySelectorAll(':scope .background-choice')).toHaveLength(2);
    await fireEvent.click(screen.getByRole('button', { name: 'Mes fonds', exact: true }));
    expect(within(library).getByRole('button', { name: 'Personnel', exact: true })).toBeDefined();
    expect(library.querySelectorAll(':scope .background-choice')).toHaveLength(1);
  });
  it('reuses common images without upload, supports undo, and keeps the resource in theme and collage saves', async () => {
    const { library } = await openLibrary();
    const paper = await within(library).findByRole('button', { name: 'Papier ivoire', exact: true });
    await fireEvent.click(paper);
    await fireEvent.click(within(library).getByRole('button', { name: 'Bleu minéral', exact: true }));
    await fireEvent.click(screen.getByRole('button', { name: fr.undo, exact: true }));
    expect(paper.getAttribute('aria-pressed')).toBe('true');
    expect(api.addResource).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le thème', exact: true }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer le thème' });
    await fireEvent.click(within(dialog).getByRole('button', { name: fr.save, exact: true }));
    await waitFor(() => expect(api.saveTheme).toHaveBeenCalledOnce());
    expect(api.saveTheme.mock.calls[0][0].background.resourceId).toBe('shared-0');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Enregistrer le thème' })).toBeNull());
    await fireEvent.click(screen.getByRole('button', { name: 'Enregistrer comme nouvelle photo' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledOnce());
    expect(api.start.mock.calls[0][1].theme.background.resourceId).toBe('shared-0');
    expect(api.start.mock.calls[0][1].photos[0].assetId).toBe('photo');
  });
  it('imports a named personal image and preserves the selected background on upload failure', async () => {
    const { library, baseElement } = await openLibrary();
    await fireEvent.click(await within(library).findByRole('button', { name: 'Papier ivoire', exact: true }));
    const inputs = [...baseElement.querySelectorAll<HTMLInputElement>(':scope input[type="file"]')];
    const input = inputs.find((i) => i.accept.includes('image/'))!;
    api.addResource.mockRejectedValueOnce(new Error('Quota atteint'));
    await fireEvent.change(input, { target: { files: [new File(['image'], 'fleurs.png', { type: 'image/png' })] } });
    await waitFor(() =>
      expect(baseElement.querySelector(':scope .collage > [role="alert"]')?.textContent).toContain('Quota atteint'),
    );
    expect(baseElement.querySelector(':scope .background-preview')?.getAttribute('src')).toBe(
      '/collages/resources/shared-0',
    );
    await fireEvent.change(input, { target: { files: [new File(['image'], 'fleurs.png', { type: 'image/png' })] } });
    await waitFor(() => expect(api.addResource).toHaveBeenCalledTimes(2));
    expect(api.addResource.mock.calls[1]).toEqual([expect.stringMatching(/^data:image\/png;base64,/), 'fleurs.png']);
    await waitFor(() =>
      expect(within(library).getByRole('button', { name: 'uploaded', exact: true }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
  });
  it('renames private backgrounds and only deletes unused unselected images after confirmation', async () => {
    items.push(privateItem('Protégé', true), privateItem('Libre'));
    const { library } = await privateLibrary();
    const protectedEntry = within(library)
      .getByRole('button', { name: 'Protégé', exact: true })
      .closest('.background-entry')!;
    expect(
      (within(protectedEntry as HTMLElement).getByRole('button', { name: fr.delete, exact: true }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const entry = within(library).getByRole('button', { name: 'Libre', exact: true }).closest('.background-entry')!;
    await fireEvent.click(within(entry as HTMLElement).getByRole('button', { name: 'Renommer le fond' }));
    const dialog = screen.getByRole('dialog', { name: 'Renommer le fond' });
    await fireEvent.input(within(dialog).getByRole('textbox'), { target: { value: 'Nouveau nom' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: fr.confirm, exact: true }));
    await waitFor(() =>
      expect(within(library).getByRole('button', { name: 'Nouveau nom', exact: true })).toBeDefined(),
    );
    expect(api.renameBackground).toHaveBeenCalledWith('Libre', 'Nouveau nom');
    const renamed = within(library)
      .getByRole('button', { name: 'Nouveau nom', exact: true })
      .closest('.background-entry')!;
    await fireEvent.click(within(renamed as HTMLElement).getByRole('button', { name: fr.delete, exact: true }));
    await fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Supprimer le fond' })).getByRole('button', {
        name: fr.confirm,
        exact: true,
      }),
    );
    await waitFor(() => expect(api.removeBackground).toHaveBeenCalledWith('Libre'));
    await waitFor(() => expect(within(library).queryByRole('button', { name: 'Nouveau nom', exact: true })).toBeNull());
  });
  it.each([false, true])('offers explicit common-copy publication only to administrators: %s', async (admin) => {
    user.isAdmin = admin;
    items.push(privateItem('Personnel'));
    await privateLibrary();
    const publish = screen.queryByRole('button', { name: 'Publier le fond', exact: true });
    if (!admin) {
      expect(publish).toBeNull();
      return;
    }
    await fireEvent.click(publish!);
    const dialog = screen.getByRole('dialog', { name: 'Publier le fond' });
    expect(dialog.textContent).toContain('copie');
    await fireEvent.click(within(dialog).getByRole('button', { name: fr.confirm, exact: true }));
    await waitFor(() => expect(api.publishBackground).toHaveBeenCalledWith('Personnel'));
    expect(items.find((i) => i.id === 'Personnel')?.scope).toBe('private');
    expect(items.find((i) => i.id === 'published-copy')?.scope).toBe('shared');
  });
  it('retries a failed library listing without altering the current collage', async () => {
    api.backgrounds.mockRejectedValueOnce(new Error('Indisponible'));
    const { library } = await openLibrary();
    await fireEvent.click(screen.getByRole('button', { name: 'Actualiser les fonds' }));
    await waitFor(() => expect(library.querySelectorAll(':scope .background-choice')).toHaveLength(16));
    expect(api.addResource).not.toHaveBeenCalled();
  });
  it('uses the new revision and common background after publishing a theme', async () => {
    user.isAdmin = true;
    const catalog = await api.open();
    catalog.themes[0].definition.background.resourceId = 'personal';
    const definition = structuredClone(catalog.themes[0].definition);
    definition.background.resourceId = 'shared-copy';
    api.publish.mockResolvedValue({ ...catalog.themes[0], published: true, revisionId: 'public-revision', definition });
    await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
    const publish = await screen.findByRole('button', { name: 'Publier pour tous', exact: true });
    await waitFor(() => expect((publish as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(publish);
    await screen.findByRole('button', { name: 'Retirer de publication', exact: true });
    await fireEvent.click(screen.getByRole('button', { name: 'Enregistrer comme nouvelle photo' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledOnce());
    expect(api.start.mock.calls[0][1]).toMatchObject({
      revisionId: 'public-revision',
      theme: { background: { resourceId: 'shared-copy' } },
    });
  });
  it('selects a new airy arrangement and retains it in the generated document', async () => {
    await render(CollageModal, { ids: ['photo'], onClose: vi.fn() });
    const layout = await screen.findByRole('combobox', { name: 'Disposition', exact: true });
    await waitFor(() => expect((layout as HTMLSelectElement).disabled).toBe(false));
    await fireEvent.change(layout, { target: { value: 'spiral' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Enregistrer comme nouvelle photo' }));
    await waitFor(() => expect(api.start).toHaveBeenCalledOnce());
    expect(api.start.mock.calls[0][1].theme).toMatchObject({
      layout: 'spiral',
      adaptation: { enabled: true, layout: 'spiral' },
    });
  });
});
