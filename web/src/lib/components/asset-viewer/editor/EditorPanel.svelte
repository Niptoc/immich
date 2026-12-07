<script lang="ts">
  import { shortcuts } from '#lib/actions/shortcut.ts';
  import { EditToolType, editManager } from '#lib/managers/edit/edit-manager.svelte.ts';
  import { transformManager } from '#lib/managers/edit/transform-manager.svelte.ts';
  import { websocketEvents } from '#lib/stores/websocket.ts';
  import { getAssetEdits, type AssetResponseDto } from '@immich/sdk';
  import { Button, HStack, IconButton } from '@immich/ui';
  import { mdiClose } from '@mdi/js';
  import { onDestroy, onMount } from 'svelte';
  import { t } from 'svelte-i18n';
  import AdjustmentsTool from './AdjustmentsTool.svelte';
  import FiltersTool from './FiltersTool.svelte';

  onMount(() => {
    return websocketEvents.on('on_asset_update', (assetUpdate) => {
      if (assetUpdate.id === asset.id) {
        asset = assetUpdate;
      }
    });
  });

  interface Props {
    asset: AssetResponseDto;
    onClose: () => void;
  }

  onMount(async () => {
    const edits = await getAssetEdits({ id: asset.id, supportsAdjustments: 'true' });
    await editManager.activateTool(EditToolType.Transform, asset, edits);
  });

  onDestroy(() => {
    editManager.cleanup();
  });

  const tabs = ['transform', 'adjustments', 'filters'] as const;
  let activeTab = $state<(typeof tabs)[number]>('transform');
  function handleTabKey(event: KeyboardEvent, index: number) {
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % 3
        : event.key === 'ArrowLeft'
          ? (index + 2) % 3
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? 2
              : -1;
    if (next < 0) return;
    event.preventDefault();
    activeTab = tabs[next];
    (event.currentTarget as HTMLElement).parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next].focus();
  }

  let saveMode = $state<'original' | 'copy'>('original');

  async function applyEdits(mode: 'original' | 'copy' = 'original') {
    if (
      editManager.isApplyingEdits ||
      transformManager.retouchStatus === 'loading' ||
      transformManager.retouchSuggestion
    )
      return;
    saveMode = mode;
    const success = await editManager.applyEdits(mode);

    if (success) {
      onClose();
    }
  }

  async function closeEditor() {
    if (editManager.isApplyingEdits) return;
    if (await editManager.closeConfirm()) {
      onClose();
    }
  }

  let { asset = $bindable(), onClose }: Props = $props();
</script>

<svelte:document
  onkeydown={(event) => {
    if (editManager.isApplyingEdits || event.defaultPrevented) return;
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.closest('input:not([type=range]), textarea') || target.isContentEditable);
    const control = target instanceof HTMLElement && target.closest('input, textarea, select, button');
    if (!typing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) void transformManager.redo();
      else void transformManager.undo();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      void closeEditor();
    } else if (!control && event.key === 'Enter') {
      event.preventDefault();
      void applyEdits();
    }
  }}
/>

<section class="dark relative flex h-full flex-col p-2 pt-3 dark:bg-immich-dark-bg dark:text-immich-dark-fg">
  <HStack class="me-4 justify-between">
    <HStack>
      <IconButton
        shape="round"
        variant="ghost"
        color="secondary"
        icon={mdiClose}
        aria-label={$t('close')}
        onclick={closeEditor}
      />
      <p class="text-lg text-immich-fg capitalize dark:text-immich-dark-fg">{$t('editor')}</p>
    </HStack>
    <div class="flex flex-col items-end gap-2">
      <Button
        shape="round"
        size="small"
        onclick={() => applyEdits('original')}
        disabled={editManager.isApplyingEdits ||
          !transformManager.isReady ||
          transformManager.isAutoEnhancing ||
          transformManager.retouchStatus === 'loading' ||
          !!transformManager.retouchSuggestion ||
          transformManager.previewError}
        loading={editManager.isApplyingEdits && saveMode === 'original'}>{$t('save')}</Button
      >
      <Button
        shape="round"
        size="small"
        variant="outline"
        onclick={() => applyEdits('copy')}
        disabled={editManager.isApplyingEdits ||
          !transformManager.isReady ||
          transformManager.isAutoEnhancing ||
          transformManager.retouchStatus === 'loading' ||
          !!transformManager.retouchSuggestion ||
          transformManager.previewError}
        loading={editManager.isApplyingEdits && saveMode === 'copy'}>{$t('editor_save_copy')}</Button
      >
    </div>
  </HStack>

  <fieldset
    class="min-h-0 flex-1 overflow-y-auto border-0 p-0"
    disabled={editManager.isApplyingEdits || !transformManager.isReady}
  >
    <div class="flex flex-wrap gap-2 px-4 pt-3">
      <Button
        size="small"
        variant="outline"
        disabled={!transformManager.canUndo}
        onclick={() => transformManager.undo()}>{$t('editor_undo')}</Button
      >
      <Button
        size="small"
        variant="outline"
        disabled={!transformManager.canRedo}
        onclick={() => transformManager.redo()}>{$t('editor_redo')}</Button
      >
      <button
        type="button"
        class="rounded-full border border-white/30 px-3 py-1 text-sm"
        aria-pressed={transformManager.comparing}
        onpointerdown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          transformManager.comparing = true;
        }}
        onpointerup={() => (transformManager.comparing = false)}
        onpointercancel={() => (transformManager.comparing = false)}
        onlostpointercapture={() => (transformManager.comparing = false)}
        onblur={() => (transformManager.comparing = false)}
        onkeydown={(event) => {
          if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            transformManager.comparing = true;
          }
        }}
        onkeyup={(event) => {
          if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            transformManager.comparing = false;
          }
        }}>{$t('editor_compare')}</button
      >
    </div>
    <div role="tablist" aria-label={$t('editor')} class="mt-4 flex gap-1 px-3">
      {#each tabs as tab, index (tab)}
        <button
          type="button"
          role="tab"
          id={`editor-tab-${tab}`}
          aria-controls="editor-tool-panel"
          aria-selected={activeTab === tab}
          tabindex={activeTab === tab ? 0 : -1}
          class={[
            'min-w-0 flex-1 rounded-md px-1 py-2 text-xs',
            activeTab === tab ? 'bg-immich-dark-primary text-black' : 'border border-white/30',
          ]}
          onclick={() => (activeTab = tab)}
          onkeydown={(event) => handleTabKey(event, index)}>{$t(`editor_tab_${tab}`)}</button
        >
      {/each}
    </div>
    {#if transformManager.previewError}<p role="alert" class="px-4 pt-3 text-sm">{$t('editor_preview_error')}</p>{/if}
    <div role="tabpanel" id="editor-tool-panel" aria-labelledby={`editor-tab-${activeTab}`}>
      {#if activeTab === 'adjustments'}
        <AdjustmentsTool assetId={asset.id} />
      {:else if activeTab === 'filters'}
        <FiltersTool />
      {:else if editManager.selectedTool}
        <editManager.selectedTool.component />
      {/if}
    </div>
  </fieldset>
  <section class="p-4">
    <Button
      variant="outline"
      onclick={() => editManager.resetAllChanges()}
      disabled={!editManager.canReset || editManager.isApplyingEdits}
      class="self-start"
      shape="round"
      size="small"
    >
      {$t('editor_reset_all_changes')}
    </Button>
  </section>
</section>
