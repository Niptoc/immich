<script lang="ts">
  import { transformManager } from '#lib/managers/edit/transform-manager.svelte.ts';
  import { PHOTO_COLOR_KEYS, PHOTO_LIGHT_KEYS } from '@immich/sdk';
  import { Button } from '@immich/ui';
  import { onDestroy } from 'svelte';
  import { t, type Translations } from 'svelte-i18n';
  import AdjustmentSlider from './AdjustmentSlider.svelte';

  let { assetId }: { assetId: string } = $props();
  onDestroy(() => transformManager.dismissRetouch());
  const fallbackMessages: Partial<Record<typeof transformManager.retouchStatus, string>> = {
    unavailable: 'editor_retouch_unavailable',
    uncertain: 'editor_retouch_uncertain',
    busy: 'editor_retouch_busy',
  };
  let fallbackMessage = $derived(fallbackMessages[transformManager.retouchStatus]);
</script>

<div class="px-4 pb-4">
  <div class="mt-4 flex flex-wrap gap-2">
    <Button
      shape="round"
      size="small"
      disabled={transformManager.isAutoEnhancing || transformManager.retouchStatus === 'loading'}
      onclick={() => transformManager.requestRetouch(assetId)}
      >{$t(transformManager.retouchStatus === 'loading' ? 'editor_auto_processing' : 'editor_retouch')}</Button
    >
  </div>
  {#if fallbackMessage}
    <div class="mt-2 flex flex-wrap items-center gap-2" role="status">
      <p class="text-sm">{$t(fallbackMessage as Translations)}</p>
      {#if transformManager.retouchStatus !== 'busy'}
        <Button
          size="small"
          variant="outline"
          disabled={transformManager.isAutoEnhancing}
          onclick={() => transformManager.autoEnhance()}
          >{$t(transformManager.isAutoEnhancing ? 'editor_auto_processing' : 'editor_auto_enhance')}</Button
        >
      {/if}
    </div>
  {/if}
  {#if transformManager.retouchSuggestion}
    <div class="mt-3 rounded-lg border border-white/30 p-3">
      {#if transformManager.retouchScene}
        <p class="mb-2 text-sm" role="status">
          {$t('editor_retouch_scene', {
            values: { scene: $t(`editor_retouch_scene_${transformManager.retouchScene}`) },
          })}
        </p>
      {/if}
      <AdjustmentSlider
        id="editor-retouch-intensity"
        label={$t('editor_retouch_intensity')}
        min={0}
        max={100}
        value={transformManager.retouchIntensity}
        oninput={(value) => transformManager.setRetouchIntensity(value)}
      />
      <div class="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          class="rounded-full border border-white/30 px-3 py-1 text-sm aria-pressed:bg-white/20"
          aria-pressed={transformManager.retouchBefore}
          onclick={() => (transformManager.retouchBefore = !transformManager.retouchBefore)}
          >{$t('editor_retouch_before')}</button
        >
        <Button size="small" variant="outline" onclick={() => transformManager.dismissRetouch()}>
          {$t('editor_retouch_discard')}
        </Button>
        <Button size="small" onclick={() => transformManager.applyRetouch()}>{$t('editor_retouch_apply')}</Button>
      </div>
    </div>
  {/if}
  {#each [{ name: 'light', keys: PHOTO_LIGHT_KEYS }, { name: 'color', keys: PHOTO_COLOR_KEYS }] as group (group.name)}
    <div class="mt-5 flex items-center justify-between gap-2">
      <h2 class="font-semibold">{$t(`editor_${group.name}` as Translations)}</h2>
      <button
        type="button"
        class="text-xs text-immich-dark-primary"
        onclick={() => transformManager.resetAdjustments(group.name as 'light' | 'color')}
      >
        {$t(`editor_reset_${group.name}` as Translations)}
      </button>
    </div>
    {#each group.keys as key (key)}
      <AdjustmentSlider
        id={`editor-${key}`}
        label={$t(`editor_adjust_${key}`)}
        value={transformManager.adjustments[key]}
        oninput={(value) => transformManager.setAdjustment(key, value)}
        oncommit={() => transformManager.commitGesture()}
        onreset={() => transformManager.resetAdjustments(key)}
      />
    {/each}
  {/each}
</div>
