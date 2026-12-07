<script lang="ts">
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import {
    adaptCollageDocument,
    adaptCollageTheme,
    boundCollageFrame,
    collageApi,
    collageBuiltInBackgrounds,
    collageFrames,
    collageLayoutIds,
    collageStickers,
    collageSvg,
    collageWarnings,
    newCollagePhoto,
    newCollageTheme,
    type CollageBackgroundItem,
    type CollageBorder,
    type CollageCatalog,
    type CollageDocument,
    type CollageLayer,
    type CollageLayout,
    type CollageOperation,
    type CollageTheme,
    type CollageThemeItem,
  } from '@immich/sdk';
  import { Button, Icon, IconButton, Modal, ModalBody, toastManager } from '@immich/ui';
  import {
    mdiArrowDown,
    mdiArrowUp,
    mdiDelete,
    mdiMinus,
    mdiPlus,
    mdiRotateLeft,
    mdiRotateRight,
    mdiStar,
    mdiStarOutline,
    mdiUndo,
  } from '@mdi/js';
  import { onDestroy, onMount } from 'svelte';
  import { t, type Translations } from 'svelte-i18n';
  import { goto, invalidateAll } from '$app/navigation';
  import CollageCanvas from './CollageCanvas.svelte';

  let { ids, onClose }: { ids: string[]; onClose: () => void } = $props();
  const tr = (key: string) => $t(`photo_collage.${key}` as Translations);
  let catalog = $state<CollageCatalog>();
  let doc = $state<CollageDocument>();
  let activeIds = $state<string[]>([...ids]);
  let selected = $state(''),
    selectedLayer = $state('');
  let tab = $state<'themes' | 'photos' | 'text' | 'stickers' | 'backgrounds'>('themes');
  let editingTheme = $state(false),
    mode = $state<'swap' | 'crop'>('swap'),
    busy = $state(true),
    error = $state(''),
    themeDirty = $state(false);
  let history = $state<Array<{ document: CollageDocument; ids: string[]; dirty: boolean }>>([]),
    acceptedWarnings = $state(false);
  let operationId = $state('');
  let sourceUrls = $state<Record<string, string>>({});
  let search = $state(''),
    collection = $state('Tous');
  let backgroundCategory = $state('all');
  let backgroundScope = $state<'shared' | 'private'>('shared');
  let backgroundLibrary = $state<CollageBackgroundItem[]>([]);
  let loadingBackgrounds = $state(false);
  let backgroundAction = $state<'rename' | 'delete' | 'publish' | ''>('');
  let pendingBackground = $state<CollageBackgroundItem>();
  let backgroundName = $state('');
  const backgroundCategories = [
    'all',
    'flower',
    'love',
    'party',
    'birthday',
    'nature',
    'neutral',
    'travel',
    'autumn',
    'personal',
  ];
  const matchingBackgrounds = $derived(
    backgroundLibrary.filter(
      (b) => b.scope === backgroundScope && (backgroundCategory === 'all' || b.category === backgroundCategory),
    ),
  );
  function backgroundLabel(item: CollageBackgroundItem) {
    const preset = collageBuiltInBackgrounds.find((b) => b.id === item.builtin);
    return preset ? tr(`background_names.${preset.key}`) : item.name;
  }
  async function loadBackgrounds() {
    if (loadingBackgrounds) return;
    loadingBackgrounds = true;
    try {
      const items = await collageApi.backgrounds();
      if (!destroyed) {
        backgroundLibrary = items;
        error = '';
      }
    } catch (error_) {
      if (!destroyed) fail(error_);
    } finally {
      loadingBackgrounds = false;
    }
  }
  function selectTab(next: typeof tab) {
    tab = next;
    if (next === 'backgrounds') void loadBackgrounds();
  }
  function startBackgroundAction(item: CollageBackgroundItem, action: typeof backgroundAction) {
    pendingBackground = item;
    backgroundName = item.name;
    backgroundAction = action;
  }
  async function confirmBackgroundAction() {
    if (!pendingBackground || !backgroundAction || busy || running) return;
    busy = true;
    try {
      switch (backgroundAction) {
        case 'rename': {
          await collageApi.renameBackground(pendingBackground.id, backgroundName.trim());
          break;
        }
        case 'delete': {
          await collageApi.removeBackground(pendingBackground.id);
          break;
        }
        case 'publish': {
          await collageApi.publishBackground(pendingBackground.id);
          break;
        }
      }
      await loadBackgrounds();
      backgroundAction = '';
      pendingBackground = undefined;
      error = '';
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  let themeDialog = $state(false),
    themeName = $state(''),
    copyTheme = $state(false),
    pendingTheme = $state<CollageThemeItem>();
  let operation = $state<CollageOperation>(),
    resumeId = $state(''),
    running = $state(false),
    pendingClose = $state(false);
  let importFile = $state<HTMLInputElement>(undefined!),
    backgroundFile = $state<HTMLInputElement>(undefined!);
  let destroyed = false;
  function showDialog(node: HTMLDialogElement) {
    node.showModal();
    return { destroy: () => node.close() };
  }
  const storageKey = `immich.collage.operation:${location.origin}:${authManager.user.id}`;
  const urls: string[] = [];
  const sources = $derived(catalog?.sources.filter((s) => activeIds.includes(s.id)) ?? []);
  const previewSources = $derived(sources.map((s) => ({ ...s, url: sourceUrls[s.id] ?? '' })));
  const current = $derived(catalog?.themes.find((t) => t.id === doc?.themeId));
  const frame = $derived(doc?.theme.frames.find((f) => f.id === selected));
  const automatic = $derived(doc?.theme.adaptation?.enabled !== false);
  const photoBorder = $derived(frame?.border ?? doc?.theme.photoBorder ?? { color: '#ffffff', width: 0 });
  const borderPalette = [
    '#ffffff',
    '#000000',
    '#f3ecdf',
    '#d4af37',
    '#ef4444',
    '#f97316',
    '#22c55e',
    '#3b82f6',
    '#a855f7',
  ];
  const adaptedThemes = $derived.by(() =>
    (catalog?.themes ?? []).map((item) => {
      try {
        const definition = adaptCollageTheme($state.snapshot(item.definition), $state.snapshot(sources));
        const background = definition.background.resourceId
          ? collageApi.url(`/resources/${definition.background.resourceId}`)
          : undefined;
        return {
          ...item,
          count: definition.frames.length,
          preview: collageSvg(
            { themeId: item.id, revisionId: item.revisionId, theme: definition, photos: [] },
            [],
            background,
            Object.fromEntries(collageStickers.map((s) => [s.id, s])),
            true,
            `preview-${item.id}-`,
          ),
        };
      } catch {
        return { ...item, count: item.definition.frames.length, preview: '' };
      }
    }),
  );
  const photo = $derived(doc?.photos.find((p) => p.frameId === selected));
  const layer = $derived(doc?.theme.layers.find((l) => l.id === selectedLayer));
  const warnings = $derived(doc ? collageWarnings(doc, sources) : []);
  const unplaced = $derived(sources.filter((s) => !doc?.photos.some((p) => p.assetId === s.id)));
  const backgroundUrl = $derived(
    doc?.theme.background.resourceId ? collageApi.url(`/resources/${doc.theme.background.resourceId}`) : undefined,
  );
  const matchingStickers = $derived(
    collageStickers.filter(
      (s) =>
        (collection === 'Tous' || s.category === collection) &&
        (s.name + s.category)
          .toLocaleLowerCase()
          .normalize('NFD')
          .replaceAll(/[\u{0300}-\u{036F}]/gu, '')
          .includes(
            search
              .toLocaleLowerCase()
              .normalize('NFD')
              .replaceAll(/[\u{0300}-\u{036F}]/gu, ''),
          ),
    ),
  );
  const canReplace = $derived(
    !!current && current.ownerId === authManager.user.id && (!current.published || authManager.user.isAdmin),
  );
  function snapshot() {
    return structuredClone($state.snapshot(doc!));
  }
  function record(before: CollageDocument, theme = editingTheme, beforeIds = activeIds) {
    history = [...history.slice(-19), { document: before, ids: [...beforeIds], dirty: themeDirty }];
    acceptedWarnings = false;
    if (theme) themeDirty = true;
    operation = undefined;
    operationId = '';
    resumeId = '';
  }
  function change(edit: (d: CollageDocument) => void, theme = editingTheme) {
    if (!doc || busy || running) return;
    const before = snapshot();
    const beforeIds = [...activeIds];
    try {
      edit(doc);
      record(before, theme, beforeIds);
    } catch (error_) {
      doc = before;
      activeIds = beforeIds;
      fail(error_);
    }
  }
  function undo() {
    if (busy || running) return;
    const previous = history.pop();
    if (!previous) return;
    doc = previous.document;
    activeIds = previous.ids;
    themeDirty = previous.dirty;
    selected = doc.theme.frames[0]?.id ?? '';
    selectedLayer = '';
    operation = undefined;
    operationId = '';
    resumeId = '';
    acceptedWarnings = false;
  }
  function pauseAdaptation(d: CollageDocument) {
    d.theme.adaptation = {
      enabled: false,
      layout: d.theme.adaptation?.layout ?? (d.theme.layout === 'free' ? 'grid' : d.theme.layout),
    };
  }
  function reorganize(layout?: CollageLayout) {
    change((d) => {
      const style = layout ?? d.theme.adaptation?.layout ?? (d.theme.layout === 'free' ? 'grid' : d.theme.layout);
      Object.assign(d, adaptCollageDocument($state.snapshot(d), $state.snapshot(sources), style));
      selected = d.theme.frames[0]?.id ?? '';
      selectedLayer = '';
    }, true);
  }
  function setAutomatic(enabled: boolean) {
    if (enabled && sources.length > 0) reorganize();
    else
      change((d) => {
        d.theme.adaptation = {
          enabled,
          layout: d.theme.adaptation?.layout ?? (d.theme.layout === 'free' ? 'grid' : d.theme.layout),
        };
      }, true);
  }
  function setBorder(value: Partial<CollageBorder>) {
    if (
      !frame ||
      (value.color && !/^#[\da-f]{6}$/i.test(value.color)) ||
      (value.width !== undefined && (!Number.isFinite(value.width) || value.width < 0 || value.width > 100))
    )
      return;
    change(() => {
      frame!.border = { ...photoBorder, ...value };
    }, true);
  }
  function borderForAll() {
    change((d) => {
      d.theme.photoBorder = { ...photoBorder };
      for (const f of d.theme.frames) f.border = { ...photoBorder };
    }, true);
  }
  function fail(e: unknown) {
    error = e instanceof Error ? e.message : tr('failed');
    toastManager.warning(error);
  }
  function switchMode() {
    editingTheme = !editingTheme;
    history = [];
    selectedLayer = '';
    if (editingTheme) tab = 'themes';
  }
  function applyTheme(item: CollageThemeItem) {
    if (!doc) return;
    const definition = adaptCollageTheme($state.snapshot(item.definition), $state.snapshot(sources));
    const old = doc.photos;
    doc = {
      themeId: item.id,
      revisionId: item.revisionId,
      theme: definition,
      photos: definition.frames.flatMap((f, i) => {
        const source = sources[i];
        if (!source) return [];
        return [
          {
            ...(old.find((p) => p.assetId === source.id) ?? newCollagePhoto(source, f, definition)),
            frameId: f.id,
            assetId: source.id,
          },
        ];
      }),
    };
    selected = definition.frames[0]?.id ?? '';
    selectedLayer = '';
    history = [];
    acceptedWarnings = false;
    themeDirty = definition.frames.length !== item.definition.frames.length;
    pendingTheme = undefined;
    operation = undefined;
    operationId = '';
    resumeId = '';
  }
  const originalsController = new AbortController();
  async function initialize() {
    try {
      catalog = await collageApi.open([...ids]);
      if (destroyed) return;
      const first =
        catalog.themes.find((t) => t.definition.frames.length === ids.length) ??
        catalog.themes.find((t) => t.definition.frames.length) ??
        catalog.themes[0];
      doc = {
        themeId: first.id,
        revisionId: first.revisionId,
        theme: structuredClone($state.snapshot(first.definition)),
        photos: [],
      };
      applyTheme(first);
      for (const source of catalog.sources) {
        if (destroyed) {
          originalsController.abort();
          return;
        }
        const response = await fetch(collageApi.url(`/originals/${source.id}`), {
          credentials: 'include',
          cache: 'no-store',
          signal: originalsController.signal,
        });
        if (!response.ok) throw new Error(tr('original_failed'));
        const blob = await response.blob();
        if (destroyed) return;
        const url = URL.createObjectURL(blob);
        urls.push(url);
        sourceUrls[source.id] = url;
      }
      const stored = sessionStorage.getItem(storageKey);
      if (stored) {
        const previous = await collageApi.status(stored).catch(() => undefined);
        if (previous && previous.status !== 'complete' && previous.status !== 'cancelled') resumeId = stored;
      }
      if (warnings.length > 0) toastManager.warning(tr('quality_warning'));
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void initialize();
  });
  onDestroy(() => {
    destroyed = true;
    originalsController.abort();
    for (const u of urls) URL.revokeObjectURL(u);
  });
  function requestClose() {
    if (themeDirty || running) pendingClose = true;
    else onClose();
  }
  function photoEdit(key: 'zoom' | 'rotation', value: number) {
    if (editingTheme || !photo || !Number.isFinite(value)) return;
    change(() => {
      photo![key] = key === 'zoom' ? Math.max(1, Math.min(8, value)) : ((value + 540) % 360) - 180;
    }, false);
  }
  function resetPhoto() {
    if (editingTheme || !photo) return;
    change(() => Object.assign(photo!, { fit: 'cover', zoom: 1, rotation: 0, positionX: 0.5, positionY: 0.5 }), false);
  }
  function setFrame(key: 'x' | 'y' | 'width' | 'height' | 'rotation', e: Event) {
    if (!editingTheme || !frame) return;
    const input = e.currentTarget as HTMLInputElement,
      value = input.valueAsNumber;
    if (!Number.isFinite(value) || !input.validity.valid) return;
    change((d) => {
      frame![key] = key === 'rotation' ? value : value / 100;
      Object.assign(frame!, boundCollageFrame(frame!, d.theme));
      d.theme.layout = 'free';
      pauseAdaptation(d);
    }, true);
  }
  function setThemeNumber(key: 'width' | 'height' | 'marginMm' | 'gapMm', e: Event) {
    if (!editingTheme || !doc) return;
    const input = e.currentTarget as HTMLInputElement,
      value = input.valueAsNumber;
    if (!Number.isFinite(value) || !input.validity.valid) return;
    if ((key === 'width' ? value : doc.theme.width) * (key === 'height' ? value : doc.theme.height) > 32_000_000) {
      toastManager.warning(tr('pixel_limit'));
      return;
    }
    change((d) => {
      d.theme[key] = value;
      d.theme.frames =
        d.theme.layout === 'free'
          ? d.theme.frames.map((f) => boundCollageFrame(f, d.theme))
          : d.theme.frames.length > 0
            ? collageFrames(
                d.theme.frames.length,
                d.theme.layout,
                d.theme.width,
                d.theme.height,
                d.theme.marginMm,
                d.theme.gapMm,
              ).map((f, i) => ({
                ...f,
                id: d.theme.frames[i].id,
                border: d.theme.frames[i]?.border ?? d.theme.photoBorder,
              }))
            : [];
    }, true);
  }
  function arrange(layout: CollageTheme['layout']) {
    if (!editingTheme) return;
    if (layout === 'free') {
      change((d) => {
        d.theme.layout = 'free';
        pauseAdaptation(d);
      }, true);
      return;
    }
    reorganize(layout);
  }
  function addFrame() {
    if (!editingTheme || !unplaced[0]) return;
    change((d) => {
      const id = crypto.randomUUID(),
        offset = d.theme.frames.length * 0.025;
      d.theme.frames.push({
        id,
        x: 0.1 + offset,
        y: 0.1 + offset,
        width: 0.3,
        height: 0.3,
        rotation: 0,
        z: d.theme.frames.length,
        border: d.theme.photoBorder,
      });
      d.photos.push({
        frameId: id,
        assetId: unplaced[0].id,
        fit: 'cover',
        zoom: 1,
        rotation: 0,
        positionX: 0.5,
        positionY: 0.5,
      });
      d.theme.layout = 'free';
      pauseAdaptation(d);
      selected = id;
      selectedLayer = '';
    }, true);
  }
  function removeFrame() {
    if (!editingTheme || !frame) return;
    change((d) => {
      d.theme.frames = d.theme.frames.filter((f) => f.id !== selected);
      d.photos = d.photos.filter((p) => p.frameId !== selected);
      pauseAdaptation(d);
      selected = d.theme.frames[0]?.id ?? '';
    }, true);
  }
  function addLayer(type: 'text' | 'sticker', stickerId?: string) {
    change((d) => {
      const sticker = collageStickers.find((s) => s.id === stickerId),
        id = crypto.randomUUID();
      d.theme.layers.push({
        id,
        type,
        stickerId,
        x: 0.12,
        y: 0.2,
        width: 0.35,
        height: 0.2,
        rotation: 0,
        z: Math.max(20, ...d.theme.frames.map((f) => f.z), ...d.theme.layers.map((l) => l.z)) + 1,
        text: type === 'text' ? tr('your_text') : (sticker?.text ?? ''),
        font: 'DejaVu Sans',
        size: type === 'text' ? 150 : sticker?.text ? 100 : 150,
        color: '#425bd4',
        bold: false,
        italic: false,
        underline: false,
        align: 'center',
      });
      selectedLayer = id;
      tab = type === 'text' ? 'text' : 'stickers';
    }, true);
  }
  function layerValue(key: keyof CollageLayer, value: string | number | boolean) {
    if (!layer || (typeof value === 'number' && !Number.isFinite(value))) return;
    change(() => {
      Object.assign(layer!, { [key]: value });
    }, true);
  }
  function moveLayer(delta: number) {
    if (!doc) return;
    change((d) => {
      const item = layer ?? frame;
      if (!item) return;
      const ordered = [...d.theme.frames, ...d.theme.layers].sort((a, b) => a.z - b.z),
        index = ordered.findIndex((x) => x.id === item.id),
        other = ordered[index + delta];
      if (other) {
        const previous = item.z;
        item.z = other.z;
        other.z = previous;
      }
    }, true);
  }
  function startThemeSave() {
    if (!doc) return;
    themeName = doc.theme.name;
    copyTheme = !canReplace;
    themeDialog = true;
  }
  async function saveTheme() {
    if (!doc || !themeName.trim()) return;
    busy = true;
    try {
      const saved = await collageApi.saveTheme(
        { ...$state.snapshot(doc.theme), name: themeName.trim() },
        copyTheme ? undefined : doc.themeId,
        copyTheme ? undefined : doc.revisionId,
      );
      catalog!.themes = [saved, ...catalog!.themes.filter((t) => t.id !== saved.id)];
      doc.themeId = saved.id;
      doc.revisionId = saved.revisionId;
      doc.theme = saved.definition;
      themeDirty = false;
      themeDialog = false;
      toastManager.primary(tr('theme_saved'));
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  async function publication() {
    if (!current || !authManager.user.isAdmin || current.ownerId !== authManager.user.id) return;
    busy = true;
    try {
      const previousBackground = current.definition.background.resourceId;
      const saved = await collageApi.publish(current.id, !current.published);
      catalog!.themes = catalog!.themes.map((item) =>
        item.id === saved.id
          ? { ...item, published: saved.published, revisionId: saved.revisionId, definition: saved.definition }
          : item,
      );
      if (doc?.themeId === saved.id) {
        doc.revisionId = saved.revisionId;
        if (doc.theme.background.resourceId === previousBackground)
          doc.theme.background.resourceId = saved.definition.background.resourceId;
      }
      toastManager.primary(tr('publication_saved'));
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  async function rate(rating: number) {
    if (!current) return;
    const theme = current;
    try {
      await collageApi.rate(theme.id, rating);
      theme.rating = rating;
      error = '';
    } catch (error_) {
      fail(error_);
    }
  }
  async function removeTheme() {
    if (!current) return;
    busy = true;
    try {
      await collageApi.removeTheme(current.id);
      catalog!.themes = catalog!.themes.filter((t) => t.id !== current!.id);
      const next = catalog!.themes.find((t) => t.definition.frames.length) ?? catalog!.themes[0];
      if (next) applyTheme(next);
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  async function chooseBlank() {
    if (!catalog || busy || running) return;
    const existing = catalog.themes.find((t) => t.definition.frames.length === 0);
    if (existing) {
      applyTheme(existing);
      return;
    }
    busy = true;
    try {
      const definition = newCollageTheme(1, 'free');
      definition.frames = [];
      definition.name = tr('blank');
      const item = await collageApi.saveTheme(definition);
      catalog.themes.push(item);
      applyTheme(item);
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  async function uploadBackground(file: Blob) {
    if (file.size > 8 * 1024 * 1024) {
      throw new Error(tr('file_limit'));
    }
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.addEventListener('load', () => resolve(String(r.result)));
      r.addEventListener('error', reject);
      r.readAsDataURL(file);
    });
    return collageApi.addResource(data, file instanceof File ? file.name.slice(0, 100) : undefined);
  }
  function applyBackground(resourceId: string, resetFit = false) {
    if (!doc || destroyed) return;
    const before = snapshot();
    doc.theme.background.resourceId = resourceId;
    if (resetFit) doc.theme.background.fit = 'cover';
    record(before, true);
  }
  async function background(e: Event) {
    if (!doc || busy || running) return;
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    busy = true;
    try {
      const resource = await uploadBackground(file);
      applyBackground(resource.id);
      backgroundScope = 'private';
      backgroundCategory = 'all';
      await loadBackgrounds();
    } catch (error_) {
      if (!destroyed) fail(error_);
    } finally {
      busy = false;
    }
  }
  function chooseBackground(item: CollageBackgroundItem) {
    if (!doc || busy || running) return;
    error = '';
    applyBackground(item.id, true);
  }
  async function importTheme(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) {
      toastManager.warning(tr('file_limit'));
      return;
    }
    busy = true;
    try {
      const bundle = JSON.parse(await file.text());
      const saved = await collageApi.importTheme(
        bundle.definition
          ? { ...bundle, resources: bundle.resources ?? [] }
          : { version: 1, definition: bundle, resources: [] },
      );
      catalog!.themes.push(saved);
      applyTheme(saved);
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  async function exportTheme() {
    if (!doc) return;
    busy = true;
    try {
      const bundle = await collageApi.exportTheme(doc.themeId),
        url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'collage-theme.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error_) {
      fail(error_);
    } finally {
      busy = false;
    }
  }
  async function saveCollage(resume = '') {
    if (editingTheme || !doc || running || busy || (!resume && doc.photos.length === 0)) return;
    if (!resume && (unplaced.length > 0 || (warnings.length > 0 && !acceptedWarnings))) {
      toastManager.warning(tr('check_before_save'));
      return;
    }
    error = '';
    running = true;
    try {
      if (resume) operation = await collageApi.status(resume);
      else if (!operation || operation.status === 'cancelled') {
        operationId ||= crypto.randomUUID();
        sessionStorage.setItem(storageKey, operationId);
        resumeId = operationId;
        operation = await collageApi.start(operationId, snapshot(), acceptedWarnings);
      }
      const id = operation!.id;
      resumeId = id;
      let polling = true;
      const timer = setInterval(() => {
        void collageApi
          .status(id)
          .then((s) => {
            if (polling && !destroyed) operation = s;
          })
          .catch(() => {});
      }, 750);
      try {
        const result = await collageApi.run(id);
        polling = false;
        operation = result;
      } finally {
        polling = false;
        clearInterval(timer);
      }
      while (!destroyed && ['pending', 'rendering', 'tagging'].includes(operation.status)) {
        await new Promise((resolve) => setTimeout(resolve, 750));
        if (!destroyed) operation = await collageApi.status(id);
      }
      if (operation.status === 'complete') {
        sessionStorage.removeItem(storageKey);
        resumeId = '';
        await invalidateAll();
        toastManager.primary(tr('saved'));
      }
    } catch (error_) {
      if (operation?.id) operation = (await collageApi.status(operation.id).catch(() => undefined)) ?? operation;
      fail(error_);
    } finally {
      running = false;
    }
  }
  async function cancel() {
    if (!operation) return;
    try {
      operation = await collageApi.cancel(operation.id);
      operationId = '';
      sessionStorage.removeItem(storageKey);
      resumeId = '';
    } catch (error_) {
      fail(error_);
    }
  }
  function removeSource(id: string) {
    if (editingTheme || !activeIds.includes(id)) return;
    change((d) => {
      const original = $state.snapshot(d);
      const removed = new Set(d.photos.filter((p) => p.assetId === id).map((p) => p.frameId));
      activeIds = activeIds.filter((i) => i !== id);
      d.photos = d.photos.filter((p) => p.assetId !== id);
      d.theme.frames = d.theme.frames.filter((f) => !removed.has(f.id));
      if (automatic && activeIds.length > 0) {
        // Use the previous decorated area, rather than the hole left by deletion.
        Object.assign(
          d,
          adaptCollageDocument(
            original,
            $state.snapshot(catalog!.sources.filter((s) => activeIds.includes(s.id))),
            original.theme.adaptation?.layout ?? (original.theme.layout === 'free' ? 'grid' : original.theme.layout),
          ),
        );
      }
      selected = d.theme.frames[0]?.id ?? '';
      selectedLayer = '';
    }, true);
  }
</script>

<Modal title={tr('title')} size="giant" onClose={requestClose}>
  <ModalBody>
    <div class="collage">
      <header>
        <div>
          <h1>{editingTheme ? tr('edit_theme') : tr('title')}</h1>
          <p>{sources.length}/10 · {tr('independent')}</p>
        </div>
        <div class="row">
          <IconButton
            icon={mdiUndo}
            aria-label={$t('undo')}
            disabled={history.length === 0 || busy || running}
            onclick={undo}
          />
          {#if editingTheme}<Button onclick={switchMode} disabled={busy || running}>{tr('finish')}</Button><Button
              onclick={startThemeSave}
              disabled={!themeDirty || busy || running}>{tr('save_theme')}</Button
            >
          {:else}<Button
              onclick={() => saveCollage()}
              disabled={busy ||
                running ||
                !doc?.photos.length ||
                unplaced.length > 0 ||
                doc.theme.frames.length !== doc.photos.length}>{tr('save_photo')}</Button
            >{/if}
        </div>
      </header>
      {#if error}<p role="alert" class="notice error">{error}</p>{/if}
      {#if busy && !doc}<p role="status">{tr('loading')}</p>{/if}
      {#if doc && catalog}
        <div class="editor" aria-busy={busy || running}>
          <aside>
            <nav class="tabs" aria-label={tr('tools')}>
              {#each ['themes', 'photos', 'text', 'stickers', 'backgrounds'] as name (name)}<button
                  type="button"
                  class:active={tab === name}
                  disabled={busy || running || (editingTheme && name === 'photos')}
                  onclick={() => selectTab(name as typeof tab)}>{tr(name)}</button
                >{/each}
            </nav>
            {#if tab === 'themes' && !editingTheme}
              <div class="row">
                <Button onclick={chooseBlank} disabled={busy || running}>{tr('blank')}</Button><Button
                  onclick={() => importFile.click()}
                  disabled={busy || running}>{tr('import')}</Button
                >
              </div>
              {#each ['personal', 'weekly', 'other'] as group (group)}
                {#if catalog.themes.some((t) => t.group === group)}<h2>{tr(group)}</h2>
                  <div class="theme-grid">
                    {#each adaptedThemes.filter((t) => t.group === group) as item (item.id)}
                      <button
                        type="button"
                        class="theme"
                        class:active={doc.themeId === item.id}
                        disabled={busy || running}
                        onclick={() => {
                          if (themeDirty) pendingTheme = item;
                          else applyTheme(item);
                        }}
                      >
                        <!-- Generated by the escaped shared SVG renderer; uploaded SVG is never inserted. -->
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        <div class="theme-preview" aria-hidden="true">{@html item.preview}</div>
                        <span>{item.definition.name}</span><small
                          >{item.count}
                          {tr('frames')} · {item.published ? tr('shared') : tr('private')}</small
                        >
                      </button>{/each}
                  </div>{/if}
              {/each}
              <div class="rating" aria-label={tr('rating')}>
                <button type="button" onclick={() => rate(0)} disabled={busy || running} aria-label={tr('zero_stars')}
                  >0</button
                >{#each [1, 2, 3, 4, 5] as n (n)}<IconButton
                    icon={(current?.rating ?? 0) >= n ? mdiStar : mdiStarOutline}
                    aria-label={`${n}/5`}
                    onclick={() => rate(n)}
                    disabled={busy || running}
                  />{/each}
              </div>
              <Button onclick={switchMode} disabled={busy || running}>{tr('edit_theme')}</Button><Button
                onclick={exportTheme}
                disabled={busy || running}>{tr('export')}</Button
              >
              {#if current?.ownerId === authManager.user.id}<Button onclick={removeTheme} disabled={busy || running}
                  >{$t('delete')}</Button
                >{/if}
              {#if authManager.user.isAdmin && current?.ownerId === authManager.user.id}<div class="publication">
                  <p>{tr('publication_note')}</p>
                  <Button onclick={publication} disabled={busy || running}
                    >{current?.published ? tr('unpublish') : tr('publish')}</Button
                  >
                </div>{/if}
              <small>{tr('ranking_updated')} {new Date(catalog.generatedAt).toLocaleString()}</small>
            {:else if tab === 'themes'}
              <div class="stack">
                <h2>{tr('theme_settings')}</h2>
                <label
                  >{tr('layout')}<select
                    value={doc.theme.layout}
                    onchange={(e) => arrange(e.currentTarget.value as CollageTheme['layout'])}
                    disabled={busy || running}
                    >{#each [...collageLayoutIds, 'free'] as v (v)}<option value={v}>{tr(v)}</option>{/each}</select
                  ></label
                >
                <div class="two">
                  {#each ['width', 'height'] as v (v)}<label
                      >{tr(v)} (px)<input
                        type="number"
                        value={doc.theme[v as 'width' | 'height']}
                        min="600"
                        max="8000"
                        step="100"
                        onchange={(e) => setThemeNumber(v as 'width' | 'height', e)}
                        disabled={busy || running}
                      /></label
                    >{/each}
                </div>
                <select
                  value={doc.theme.format}
                  aria-label={tr('format')}
                  onchange={(e) => {
                    const value = e.currentTarget.value as 'jpeg' | 'png';
                    change((d) => (d.theme.format = value), true);
                  }}
                  disabled={busy || running}><option value="jpeg">JPEG</option><option value="png">PNG</option></select
                >
                <div class="two">
                  {#each ['marginMm', 'gapMm'] as v (v)}<label
                      >{tr(v)} (mm)<input
                        type="number"
                        value={doc.theme[v as 'marginMm' | 'gapMm']}
                        min="0"
                        max={v === 'gapMm' ? 8 : 20}
                        onchange={(e) => setThemeNumber(v as 'marginMm' | 'gapMm', e)}
                        disabled={busy || running}
                      /></label
                    >{/each}
                </div>
                <p>{doc.theme.frames.length} {tr('frames')}</p>
                <Button onclick={addFrame} disabled={busy || running || unplaced.length === 0}>{tr('add_frame')}</Button
                >
                <Button onclick={() => selectTab('backgrounds')} disabled={busy || running}
                  >{tr('background_library')}</Button
                >
              </div>
            {:else if tab === 'backgrounds'}
              <section class="stack" aria-label={tr('background_library')}>
                <div class="row" aria-label={tr('background_scope')}>
                  <button
                    type="button"
                    class:active={backgroundScope === 'shared'}
                    aria-pressed={backgroundScope === 'shared'}
                    disabled={busy || running}
                    onclick={() => {
                      backgroundScope = 'shared';
                      backgroundCategory = 'all';
                    }}>{tr('shared_backgrounds')}</button
                  >
                  <button
                    type="button"
                    class:active={backgroundScope === 'private'}
                    aria-pressed={backgroundScope === 'private'}
                    disabled={busy || running}
                    onclick={() => {
                      backgroundScope = 'private';
                      backgroundCategory = 'all';
                    }}>{tr('my_backgrounds')}</button
                  >
                </div>
                <label
                  >{tr('color')}<input
                    type="color"
                    value={doc.theme.background.color}
                    onchange={(e) => {
                      const color = e.currentTarget.value;
                      change((d) => {
                        d.theme.background.color = color;
                      }, true);
                    }}
                    disabled={busy || running}
                  /></label
                >
                <Button onclick={() => backgroundFile.click()} disabled={busy || running}
                  >{tr('load_background')}</Button
                >
                <label
                  >{tr('background_category')}<select
                    value={backgroundCategory}
                    onchange={(e) => (backgroundCategory = e.currentTarget.value)}
                    disabled={busy || running}
                  >
                    {#each backgroundCategories as category (category)}<option value={category}
                        >{tr(`background_categories.${category}`)}</option
                      >{/each}
                  </select></label
                >
                {#if loadingBackgrounds}<p role="status">{tr('loading_backgrounds')}</p>{/if}
                <div class="background-grid">
                  {#each matchingBackgrounds as item (item.id)}
                    <div class="background-entry">
                      <button
                        type="button"
                        class="background-choice"
                        aria-label={backgroundLabel(item)}
                        aria-pressed={doc.theme.background.resourceId === item.id}
                        disabled={busy || running}
                        onclick={() => chooseBackground(item)}
                      >
                        <img
                          src={collageApi.url(`/backgrounds/${item.id}/preview`)}
                          alt=""
                          width="240"
                          height="180"
                          loading="lazy"
                          decoding="async"
                        />
                        <span>{backgroundLabel(item)}</span>
                      </button>
                      {#if item.scope === 'private'}
                        <div class="row background-actions">
                          <button
                            type="button"
                            disabled={busy || running}
                            onclick={() => startBackgroundAction(item, 'rename')}>{tr('rename_background')}</button
                          >
                          <button
                            type="button"
                            disabled={busy || running || item.inUse || doc.theme.background.resourceId === item.id}
                            onclick={() => startBackgroundAction(item, 'delete')}>{$t('delete')}</button
                          >
                          {#if authManager.user.isAdmin}<button
                              type="button"
                              disabled={busy || running}
                              onclick={() => startBackgroundAction(item, 'publish')}>{tr('publish_background')}</button
                            >{/if}
                        </div>
                        {#if item.inUse || doc.theme.background.resourceId === item.id}<small
                            >{tr('background_in_use')}</small
                          >{/if}
                      {/if}
                    </div>
                  {/each}
                </div>
                {#if !loadingBackgrounds && matchingBackgrounds.length === 0}<p>{tr('no_backgrounds')}</p>{/if}
                <Button onclick={() => loadBackgrounds()} disabled={busy || running || loadingBackgrounds}
                  >{tr('refresh_backgrounds')}</Button
                >
                {#if doc.theme.background.resourceId}
                  <img class="background-preview" src={backgroundUrl} alt={tr('background')} />
                  <label
                    >{tr('fit')}<select
                      value={doc.theme.background.fit}
                      onchange={(e) => {
                        const fit = e.currentTarget.value as 'cover' | 'contain' | 'repeat';
                        change((d) => {
                          d.theme.background.fit = fit;
                        }, true);
                      }}
                      disabled={busy || running}
                    >
                      {#each ['cover', 'contain', 'repeat'] as fit (fit)}<option value={fit}>{tr(fit)}</option>{/each}
                    </select></label
                  >
                  <Button
                    onclick={() =>
                      change((d) => {
                        delete d.theme.background.resourceId;
                      }, true)}
                    disabled={busy || running}>{tr('remove_background')}</Button
                  >
                {/if}
                <Button onclick={startThemeSave} disabled={busy || running || !themeDirty}>{tr('save_theme')}</Button>
              </section>
            {:else if tab === 'photos'}
              <h2>{tr('photos')}</h2>
              {#each sources as source (source.id)}<div class="source-row">
                  <img src={sourceUrls[source.id]} alt="" /><span>{source.name}</span><IconButton
                    icon={mdiDelete}
                    aria-label={tr('remove_source')}
                    onclick={() => removeSource(source.id)}
                    disabled={busy || running}
                  />
                </div>{/each}
            {:else if tab === 'text' || tab === 'stickers'}
              {#if tab === 'text'}<Button onclick={() => addLayer('text')} disabled={busy || running}
                  >{tr('add_text')}</Button
                >{:else}
                <h2>{tr('stickers')} · 64</h2>
                <label>{tr('search')}<input type="search" bind:value={search} disabled={busy || running} /></label
                ><label
                  >{tr('collection')}<select bind:value={collection} disabled={busy || running}
                    ><option value="Tous">{tr('all')}</option
                    >{#each [...new Set(collageStickers.map((s) => s.category))] as group (group)}<option
                        >{group}</option
                      >{/each}</select
                  ></label
                >
                <div class="stickers">
                  {#each matchingStickers as sticker (sticker.id)}<button
                      type="button"
                      disabled={busy || running}
                      onclick={() => addLayer('sticker', sticker.id)}
                      aria-label={sticker.name}
                      >{#if sticker.path}<Icon icon={sticker.path} size="28" />{:else}<strong>{sticker.text}</strong
                        >{/if}<small>{sticker.name}</small></button
                    >{/each}
                </div>
              {/if}
              {#if layer}<div class="stack layer-editor">
                  <h2>{tr('selected_element')}</h2>
                  {#if layer.type === 'text'}<label
                      >{tr('text')}<textarea
                        rows="3"
                        value={layer.text}
                        maxlength="2000"
                        onchange={(e) => layerValue('text', e.currentTarget.value)}
                        disabled={busy || running}></textarea></label
                    ><label
                      >{tr('font')}<select
                        value={layer.font}
                        onchange={(e) => layerValue('font', e.currentTarget.value)}
                        disabled={busy || running}
                        >{#each ['DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono'] as font (font)}<option
                            >{font}</option
                          >{/each}</select
                      ></label
                    >{/if}
                  <div class="two">
                    <label
                      >{tr('size')} (px)<input
                        type="number"
                        min="12"
                        max="1200"
                        value={layer.size}
                        onchange={(e) => {
                          if (e.currentTarget.validity.valid) layerValue('size', e.currentTarget.valueAsNumber);
                        }}
                        disabled={busy || running}
                      /></label
                    ><label
                      >{tr('color')}<input
                        type="color"
                        value={layer.color}
                        onchange={(e) => layerValue('color', e.currentTarget.value)}
                        disabled={busy || running}
                      /></label
                    >
                  </div>
                  {#if layer.type === 'text'}<div class="row">
                      {#each ['bold', 'italic', 'underline'] as v (v)}<button
                          type="button"
                          class:active={layer[v as 'bold' | 'italic' | 'underline']}
                          onclick={() =>
                            layerValue(v as keyof CollageLayer, !layer![v as 'bold' | 'italic' | 'underline'])}
                          disabled={busy || running}>{tr(v)}</button
                        >{/each}
                    </div>
                    <label
                      >{tr('alignment')}<select
                        value={layer.align}
                        onchange={(e) => layerValue('align', e.currentTarget.value)}
                        disabled={busy || running}
                        >{#each ['left', 'center', 'right'] as v (v)}<option value={v}>{tr(v)}</option>{/each}</select
                      ></label
                    >{/if}
                  <label
                    >{tr('rotation')} (°)<input
                      type="number"
                      min="-180"
                      max="180"
                      value={layer.rotation}
                      onchange={(e) => {
                        if (e.currentTarget.validity.valid) layerValue('rotation', e.currentTarget.valueAsNumber);
                      }}
                      disabled={busy || running}
                    /></label
                  >
                  <div class="two">
                    {#each ['x', 'y', 'width', 'height'] as v (v)}<label
                        >{tr(v)} (%)<input
                          type="number"
                          min={v === 'width' || v === 'height' ? 1 : 0}
                          max="100"
                          value={Math.round(layer[v as 'x' | 'y' | 'width' | 'height'] * 100)}
                          onchange={(e) => {
                            if (e.currentTarget.validity.valid)
                              layerValue(v as keyof CollageLayer, e.currentTarget.valueAsNumber / 100);
                          }}
                          disabled={busy || running}
                        /></label
                      >{/each}
                  </div>
                  <div class="row">
                    <IconButton
                      icon={mdiArrowUp}
                      aria-label={tr('forward')}
                      onclick={() => moveLayer(1)}
                      disabled={busy || running}
                    /><IconButton
                      icon={mdiArrowDown}
                      aria-label={tr('backward')}
                      onclick={() => moveLayer(-1)}
                      disabled={busy || running}
                    /><IconButton
                      icon={mdiDelete}
                      aria-label={$t('delete')}
                      onclick={() =>
                        change((d) => {
                          d.theme.layers = d.theme.layers.filter((l) => l.id !== selectedLayer);
                          selectedLayer = '';
                        }, true)}
                      disabled={busy || running}
                    />
                  </div>
                </div>{/if}
            {/if}
            <input
              type="file"
              accept=".json,application/json"
              bind:this={importFile}
              onchange={importTheme}
              hidden
            /><input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              bind:this={backgroundFile}
              onchange={background}
              hidden
            />
          </aside>
          <main>
            <section class="context arrangement" aria-label={tr('adaptive_layout')}>
              <label class="check"
                ><input
                  type="checkbox"
                  checked={automatic}
                  onchange={(e) => setAutomatic(e.currentTarget.checked)}
                  disabled={busy || running}
                />{tr('adaptive_layout')}</label
              >
              <div class="row">
                <label
                  >{tr('layout')}<select
                    value={automatic
                      ? (doc.theme.adaptation?.layout ?? (doc.theme.layout === 'free' ? 'grid' : doc.theme.layout))
                      : 'free'}
                    disabled={busy || running || sources.length === 0}
                    onchange={(e) => {
                      if (e.currentTarget.value === 'free') {
                        change((d) => {
                          d.theme.layout = 'free';
                          pauseAdaptation(d);
                        }, true);
                        if (!editingTheme) switchMode();
                      } else reorganize(e.currentTarget.value as CollageLayout);
                    }}
                  >
                    {#each [...collageLayoutIds, 'free'] as value (value)}<option {value}>{tr(value)}</option>{/each}
                  </select></label
                >
                <Button onclick={() => reorganize()} disabled={busy || running || sources.length === 0}
                  >{tr('reorganize')}</Button
                >
              </div>
              {#if !automatic}<p class="hint">{tr('manual_layout_note')}</p>{/if}
              {#if sources.length === 0}<p role="status">{tr('empty_collage')}</p>{/if}
            </section>
            {#if editingTheme}<div class="notice">
                <strong>{tr('theme_mode')}</strong>
                <p>{tr('photos_locked')}</p>
              </div>{/if}
            <div class="row space">
              <h2>{doc.theme.name}{themeDirty ? ' *' : ''}</h2>
              <small>{doc.theme.width} × {doc.theme.height} px</small>
            </div>
            <div class="stage">
              <CollageCanvas
                bind:doc
                bind:selected
                bind:selectedLayer
                {editingTheme}
                {mode}
                sources={previewSources}
                {backgroundUrl}
                onCommit={(before) => record(before)}
                onRemovePhoto={removeSource}
                onSelectLayer={(type) => (tab = type === 'text' ? 'text' : 'stickers')}
                disabled={busy || running}
              />
            </div>
            {#if selectedLayer}<p>{tr('selected_element')} · {tr('free_move')}</p>
            {:else if frame}<section class="context">
                <div class="row space">
                  <strong>{tr('frame')} {doc.theme.frames.indexOf(frame) + 1}</strong>
                  <div class="row">
                    {#if photo && !editingTheme}<IconButton
                        icon={mdiDelete}
                        aria-label={tr('remove_source')}
                        onclick={() => removeSource(photo!.assetId)}
                        disabled={busy || running}
                      />{/if}
                    <button
                      type="button"
                      class:active={mode === 'swap'}
                      disabled={editingTheme || busy || running}
                      onclick={() => (mode = 'swap')}>{tr('swap')}</button
                    ><button
                      type="button"
                      class:active={mode === 'crop'}
                      disabled={editingTheme || busy || running}
                      onclick={() => (mode = 'crop')}>{tr('crop')}</button
                    >
                  </div>
                </div>
                {#if editingTheme}<div class="frame-fields">
                    {#each ['x', 'y', 'width', 'height', 'rotation'] as v (v)}<label
                        >{tr(v)} ({v === 'rotation' ? '°' : '%'})<input
                          type="number"
                          min={v === 'rotation' ? -180 : v === 'width' || v === 'height' ? 4 : -100}
                          max={v === 'rotation' ? 180 : 100}
                          value={Math.round(
                            v === 'rotation' ? frame.rotation : frame[v as 'x' | 'y' | 'width' | 'height'] * 100,
                          )}
                          onchange={(e) => setFrame(v as 'x' | 'y' | 'width' | 'height' | 'rotation', e)}
                          disabled={busy || running}
                        /></label
                      >{/each}
                  </div>
                  <p class="hint">{tr('handles_hint')}</p>
                  <div class="row">
                    <Button onclick={removeFrame} disabled={busy || running}>{tr('remove_frame')}</Button><IconButton
                      icon={mdiArrowUp}
                      aria-label={tr('forward')}
                      onclick={() => moveLayer(1)}
                      disabled={busy || running}
                    /><IconButton
                      icon={mdiArrowDown}
                      aria-label={tr('backward')}
                      onclick={() => moveLayer(-1)}
                      disabled={busy || running}
                    />
                  </div>
                {:else if photo}<div class="row">
                    <Button
                      onclick={() =>
                        change(
                          () => Object.assign(photo!, { fit: 'contain', zoom: 1, positionX: 0.5, positionY: 0.5 }),
                          false,
                        )}
                      disabled={busy || running}>{tr('contain')}</Button
                    >
                    <Button
                      onclick={() =>
                        change(
                          () => Object.assign(photo!, { fit: 'cover', zoom: 1, positionX: 0.5, positionY: 0.5 }),
                          false,
                        )}
                      disabled={busy || running}>{tr('cover')}</Button
                    >
                    <IconButton
                      icon={mdiMinus}
                      aria-label={tr('zoom_out')}
                      onclick={() => photoEdit('zoom', photo!.zoom - 0.1)}
                      disabled={busy || running}
                    /><span>{Math.round(photo.zoom * 100)} %</span><IconButton
                      icon={mdiPlus}
                      aria-label={tr('zoom_in')}
                      onclick={() => photoEdit('zoom', photo!.zoom + 0.1)}
                      disabled={busy || running}
                    /><IconButton
                      icon={mdiRotateLeft}
                      aria-label={tr('rotate_left')}
                      onclick={() => photoEdit('rotation', photo!.rotation - 90)}
                      disabled={busy || running}
                    /><IconButton
                      icon={mdiRotateRight}
                      aria-label={tr('rotate_right')}
                      onclick={() => photoEdit('rotation', photo!.rotation + 90)}
                      disabled={busy || running}
                    /><label
                      >{tr('rotation')}<input
                        class="angle"
                        type="number"
                        min="-180"
                        max="180"
                        value={photo.rotation}
                        onchange={(e) => photoEdit('rotation', e.currentTarget.valueAsNumber)}
                        disabled={busy || running}
                      /></label
                    ><Button onclick={resetPhoto} disabled={busy || running}>{tr('reset_crop')}</Button>
                  </div>
                  <p class="hint">{mode === 'crop' ? tr('crop_hint') : tr('swap_hint')}</p>{/if}
                <div class="stack border-editor">
                  <h2>{tr('photo_border')}</h2>
                  <div class="row border-palette" aria-label={tr('border_palette')}>
                    {#each borderPalette as color (color)}<button
                        type="button"
                        class="swatch"
                        style={`--swatch:${color}`}
                        aria-label={color}
                        aria-pressed={photoBorder.color === color}
                        disabled={busy || running}
                        onclick={() => setBorder({ color })}
                      ></button>{/each}
                  </div>
                  <div class="row">
                    <label
                      >{tr('color')}<input
                        type="color"
                        value={photoBorder.color}
                        onchange={(e) => setBorder({ color: e.currentTarget.value })}
                        disabled={busy || running}
                      /></label
                    >
                    <label
                      >{tr('hex_color')}<input
                        class="hex-color"
                        type="text"
                        value={photoBorder.color}
                        pattern="#[0-9a-fA-F]{6}"
                        maxlength="7"
                        onchange={(e) => {
                          if (/^#[\da-f]{6}$/i.test(e.currentTarget.value)) setBorder({ color: e.currentTarget.value });
                          else e.currentTarget.value = photoBorder.color;
                        }}
                        disabled={busy || running}
                      /></label
                    >
                  </div>
                  <label
                    >{tr('border_width')} · {photoBorder.width} px<input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value={photoBorder.width}
                      oninput={(e) => setBorder({ width: e.currentTarget.valueAsNumber })}
                      disabled={busy || running}
                    /></label
                  >
                  <Button onclick={borderForAll} disabled={busy || running}>{tr('border_all')}</Button>
                </div>
              </section>{/if}
            {#if unplaced.length}<div class="notice warning">
                <p>{unplaced.length} {tr('unplaced')}</p>
                {#if editingTheme}<Button onclick={addFrame} disabled={busy || running}>{tr('add_frame')}</Button
                  ><Button onclick={() => arrange('grid')} disabled={busy || running}>{tr('place_all')}</Button
                  >{:else}<Button onclick={switchMode} disabled={busy || running}>{tr('edit_theme')}</Button>{/if}
              </div>{/if}
            <div class="film">
              {#each sources as source (source.id)}<div class="film-item">
                  <button
                    type="button"
                    disabled={editingTheme || busy || running}
                    class:active={photo?.assetId === source.id}
                    onclick={() => {
                      selected = doc!.photos.find((p) => p.assetId === source.id)?.frameId ?? '';
                      selectedLayer = '';
                    }}
                    ><img src={sourceUrls[source.id]} alt={source.name} /><small
                      >{doc.photos.some((p) => p.assetId === source.id) ? '' : tr('to_place')}</small
                    ></button
                  ><IconButton
                    icon={mdiDelete}
                    aria-label={`${tr('remove_source')} · ${source.name}`}
                    onclick={() => removeSource(source.id)}
                    disabled={editingTheme || busy || running}
                  />
                </div>{/each}
            </div>
            {#if warnings.length}<section class="notice warning" aria-live="polite">
                <h2>{tr('quality_warning')}</h2>
                <ul>
                  {#each warnings as warning, warningIndex (warningIndex)}<li>{warning}</li>{/each}
                </ul>
                <label class="check"
                  ><input
                    type="checkbox"
                    bind:checked={acceptedWarnings}
                    disabled={editingTheme || busy || running}
                  />{tr('accept_quality')}</label
                >
              </section>{/if}
            {#if resumeId && !running && operation?.status !== 'complete'}<div class="notice">
                <p>{tr('resume_note')}</p>
                <Button onclick={() => saveCollage(resumeId)} disabled={editingTheme || busy}>{tr('resume')}</Button>
              </div>{/if}
            {#if operation}<div class="notice" aria-live="polite">
                <p>{tr(operation.status)} · {operation.progress} %</p>
                {#if operation.error}<p>
                    {operation.error}
                  </p>{/if}{#if running && ['pending', 'rendering'].includes(operation.status)}<Button onclick={cancel}
                    >{$t('cancel')}</Button
                  >{/if}{#if operation.status === 'complete' && operation.assetId}<Button
                    onclick={() => {
                      onClose();
                      void goto(Route.viewAsset({ id: operation!.assetId! }));
                    }}>{tr('open_photo')}</Button
                  >{/if}
              </div>{/if}
          </main>
        </div>
      {/if}
      {#if pendingBackground && backgroundAction}<dialog
          use:showDialog
          class="dialog"
          aria-label={tr(`${backgroundAction}_background`)}
          oncancel={() => {
            pendingBackground = undefined;
            backgroundAction = '';
          }}
        >
          <h2>{tr(`${backgroundAction}_background`)}</h2>
          {#if backgroundAction === 'rename'}<label
              >{$t('name')}<input bind:value={backgroundName} maxlength="100" /></label
            >
          {:else}<p>
              {backgroundAction === 'publish' ? tr('publish_background_note') : tr('delete_background_note')} · {pendingBackground.name}
            </p>{/if}
          <div class="row">
            <Button
              onclick={() => {
                pendingBackground = undefined;
                backgroundAction = '';
              }}
              disabled={busy}>{$t('cancel')}</Button
            >
            <Button
              onclick={confirmBackgroundAction}
              disabled={busy || (backgroundAction === 'rename' && !backgroundName.trim())}>{$t('confirm')}</Button
            >
          </div>
        </dialog>{/if}
      {#if themeDialog}<dialog
          use:showDialog
          class="dialog"
          oncancel={() => {
            themeDialog = false;
            pendingTheme = undefined;
            pendingClose = false;
          }}
          aria-label={tr('save_theme')}
        >
          <h2>{tr('save_theme')}</h2>
          <label>{$t('name')}<input bind:value={themeName} maxlength="100" /></label><label class="check"
            ><input type="radio" bind:group={copyTheme} value={false} disabled={!canReplace} />{tr(
              'replace_theme',
            )}</label
          ><label class="check"><input type="radio" bind:group={copyTheme} value={true} />{tr('copy_theme')}</label>
          <div class="row">
            <Button onclick={() => (themeDialog = false)} disabled={busy}>{$t('cancel')}</Button><Button
              onclick={saveTheme}
              disabled={busy || !themeName.trim()}>{$t('save')}</Button
            >
          </div>
        </dialog>{/if}
      {#if pendingTheme}<dialog
          use:showDialog
          class="dialog"
          oncancel={() => {
            themeDialog = false;
            pendingTheme = undefined;
            pendingClose = false;
          }}
          aria-label={tr('apply_theme')}
        >
          <h2>{tr('apply_theme')}</h2>
          <p>{tr('adapt_note')}</p>
          {#if themeDirty}<p>{tr('unsaved_theme')}</p>{/if}
          <div class="row">
            <Button onclick={() => (pendingTheme = undefined)}>{$t('cancel')}</Button><Button
              onclick={() => applyTheme(pendingTheme!)}>{tr('apply_theme')}</Button
            >
          </div>
        </dialog>{/if}
      {#if pendingClose}<dialog
          use:showDialog
          class="dialog"
          oncancel={() => {
            themeDialog = false;
            pendingTheme = undefined;
            pendingClose = false;
          }}
          aria-label={tr('close')}
        >
          <p>{running ? tr('resume_note') : tr('unsaved_theme')}</p>
          <div class="row">
            <Button onclick={() => (pendingClose = false)}>{$t('cancel')}</Button><Button onclick={onClose}
              >{tr('close')}</Button
            >
          </div>
        </dialog>{/if}
    </div>
  </ModalBody>
</Modal>

<style>
  @font-face {
    font-family: 'DejaVu Sans';
    src: url('/collage-fonts/DejaVuSans.ttf');
    font-weight: 400;
  }
  @font-face {
    font-family: 'DejaVu Sans';
    src: url('/collage-fonts/DejaVuSans-Bold.ttf');
    font-weight: 700;
  }
  @font-face {
    font-family: 'DejaVu Sans';
    src: url('/collage-fonts/DejaVuSans-Oblique.ttf');
    font-style: italic;
  }
  @font-face {
    font-family: 'DejaVu Sans';
    src: url('/collage-fonts/DejaVuSans-BoldOblique.ttf');
    font-style: italic;
    font-weight: 700;
  }
  @font-face {
    font-family: 'DejaVu Serif';
    src: url('/collage-fonts/DejaVuSerif.ttf');
  }
  @font-face {
    font-family: 'DejaVu Serif';
    src: url('/collage-fonts/DejaVuSerif-Bold.ttf');
    font-weight: 700;
  }
  @font-face {
    font-family: 'DejaVu Serif';
    src: url('/collage-fonts/DejaVuSerif-Italic.ttf');
    font-style: italic;
  }
  @font-face {
    font-family: 'DejaVu Serif';
    src: url('/collage-fonts/DejaVuSerif-BoldItalic.ttf');
    font-weight: 700;
    font-style: italic;
  }
  @font-face {
    font-family: 'DejaVu Sans Mono';
    src: url('/collage-fonts/DejaVuSansMono.ttf');
  }
  @font-face {
    font-family: 'DejaVu Sans Mono';
    src: url('/collage-fonts/DejaVuSansMono-Bold.ttf');
    font-weight: 700;
  }
  @font-face {
    font-family: 'DejaVu Sans Mono';
    src: url('/collage-fonts/DejaVuSansMono-Oblique.ttf');
    font-style: italic;
  }
  @font-face {
    font-family: 'DejaVu Sans Mono';
    src: url('/collage-fonts/DejaVuSansMono-BoldOblique.ttf');
    font-weight: 700;
    font-style: italic;
  }
  .collage {
    --panel: rgb(var(--immich-bg));
    --ink: rgb(var(--immich-fg));
    --line: color-mix(in srgb, var(--ink) 15%, transparent);
    --accent: rgb(var(--immich-primary));
    color: var(--ink);
    position: relative;
  }
  :global(.dark) .collage {
    --panel: rgb(var(--immich-dark-bg));
    --ink: rgb(var(--immich-dark-fg));
    --accent: rgb(var(--immich-dark-primary));
  }
  header,
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  header,
  .space {
    justify-content: space-between;
  }
  header {
    margin-bottom: 18px;
  }
  h1 {
    font-size: 21px;
    font-weight: 500;
  }
  h2 {
    font-size: 14px;
    font-weight: 500;
    margin: 13px 0 8px;
  }
  p,
  small,
  .hint {
    font-size: 12px;
  }
  small,
  .hint {
    opacity: 0.75;
  }
  .editor {
    display: grid;
    grid-template-columns: 255px minmax(0, 1fr);
    gap: 22px;
  }
  aside {
    border-right: 1px solid var(--line);
    padding-right: 16px;
    min-width: 0;
    max-height: calc(100dvh - 255px);
    overflow-y: auto;
  }
  main {
    min-width: 0;
  }
  .tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px;
    margin-bottom: 20px;
  }
  button {
    border: 1px solid var(--line);
    padding: 7px 9px;
    border-radius: 7px;
  }
  .tabs button {
    padding: 9px 3px;
    font-size: 11px;
    border-color: transparent;
  }
  button.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  label {
    display: grid;
    gap: 5px;
    font-size: 12px;
  }
  input,
  select,
  textarea {
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
    border-radius: 6px;
    padding: 7px;
    min-width: 0;
    width: 100%;
  }
  input[type='color'] {
    width: 48px;
    height: 34px;
    padding: 3px;
  }
  input[type='checkbox'],
  input[type='radio'] {
    width: 17px;
    height: 17px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 13px 0;
  }
  .theme-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 9px;
  }
  .theme {
    display: grid;
    gap: 4px;
    text-align: left;
    padding: 5px;
    font-size: 12px;
  }
  .theme-preview {
    width: 100%;
    aspect-ratio: 4/3;
    object-fit: contain;
    background: color-mix(in srgb, var(--ink) 5%, var(--panel));
  }
  .theme-preview :global(svg) {
    width: 100%;
    height: 100%;
  }
  .arrangement {
    margin: 0 0 14px;
  }
  .arrangement .check {
    margin: 0;
  }
  .film-item {
    display: grid;
    justify-items: center;
    gap: 4px;
  }
  .border-editor {
    border-top: 1px solid var(--line);
    padding-top: 8px;
  }
  .swatch {
    width: 24px;
    height: 24px;
    padding: 0;
    background: var(--swatch);
  }
  .swatch[aria-pressed='true'] {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .context .hex-color {
    width: 115px;
  }
  .theme small {
    font-size: 10px;
  }
  .rating {
    display: flex;
    align-items: center;
    gap: 0;
    flex-wrap: wrap;
    margin: 12px 0;
  }
  .rating :global(button) {
    width: 20px;
    height: 20px;
    min-width: 20px;
    padding: 1.5px;
  }
  .stack {
    display: grid;
    gap: 12px;
  }
  .two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .stage {
    background: color-mix(in srgb, var(--ink) 5%, var(--panel));
    padding: 20px;
    display: grid;
    place-items: center;
  }
  .notice {
    padding: 12px;
    margin: 12px 0;
    border-radius: 8px;
    background: color-mix(in srgb, var(--accent) 9%, var(--panel));
    font-size: 12px;
  }
  .notice.warning {
    border-left: 3px solid #d6a24b;
  }
  .notice.error {
    border-left: 3px solid #c84646;
  }
  ul {
    list-style: disc;
    padding-left: 17px;
  }
  .context {
    border: 1px solid var(--line);
    padding: 11px;
    border-radius: 8px;
    margin-top: 14px;
    display: grid;
    gap: 9px;
  }
  .context label {
    display: inline-grid;
  }
  .context .angle {
    width: 75px;
  }
  .frame-fields {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 7px;
  }
  .film {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    margin: 18px 0;
  }
  .film button {
    padding: 3px;
    width: 65px;
  }
  .film img {
    width: 100%;
    height: 47px;
    object-fit: cover;
    border-radius: 4px;
  }
  .film small {
    font-size: 10px;
  }
  .source-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 8px 0;
    font-size: 11px;
  }
  .source-row img {
    width: 44px;
    height: 40px;
    object-fit: cover;
  }
  .source-row span {
    overflow-wrap: anywhere;
    flex: 1;
  }
  .stickers {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
    margin-top: 12px;
  }
  .stickers button {
    display: flex;
    min-width: 0;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    color: var(--accent);
  }
  .stickers small {
    font-size: 10px;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .stickers strong {
    white-space: pre-line;
    font-size: 9px;
    overflow-wrap: anywhere;
  }
  .layer-editor {
    border-top: 1px solid var(--line);
    margin-top: 16px;
    padding-top: 10px;
  }
  .background-preview {
    width: 100%;
    height: 70px;
    object-fit: cover;
  }
  .background-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .background-choice {
    display: grid;
    gap: 5px;
    padding: 4px;
    text-align: left;
    min-width: 0;
    font-size: 11px;
  }
  .background-choice img {
    width: 100%;
    height: auto;
    aspect-ratio: 4/3;
    object-fit: cover;
    border-radius: 4px;
  }
  .background-entry {
    display: grid;
    gap: 5px;
    align-content: start;
    min-width: 0;
  }
  .background-actions {
    gap: 4px;
  }
  .background-actions button {
    font-size: 10px;
    padding: 4px;
  }
  .background-choice[aria-pressed='true'] {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
  }
  .publication {
    margin: 15px 0;
  }
  .dialog {
    position: absolute;
    inset: 30px 10% auto;
    z-index: 1100;
    background: var(--panel);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 22px;
    display: grid;
    gap: 14px;
    outline: 100vmax solid #0005;
  }
  @media (max-width: 760px) {
    .editor {
      grid-template-columns: 205px minmax(0, 1fr);
      gap: 12px;
    }
    .stage {
      padding: 8px;
    }
    .frame-fields {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @media (max-width: 570px) {
    .editor {
      display: flex;
      flex-direction: column;
    }
    aside {
      border-right: 0;
      border-bottom: 1px solid var(--line);
      padding: 0 0 14px;
    }
    .theme-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .dialog {
      inset: 15px 0 auto;
    }
    .stickers {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
</style>
