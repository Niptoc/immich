<script lang="ts">
  import { transformManager } from '$lib/managers/edit/transform-manager.svelte';
  import { PHOTO_LIGHT_KEYS, PHOTO_COLOR_KEYS } from '@immich/sdk';
  import { t } from 'svelte-i18n';
  import AdjustmentSlider from './AdjustmentSlider.svelte';
</script>

<div class="px-4 pb-4">
  <button
    type="button"
    class="mt-4 w-full rounded-full border border-immich-dark-primary px-3 py-2 text-sm text-immich-dark-primary"
    disabled={transformManager.isAutoEnhancing}
    aria-busy={transformManager.isAutoEnhancing}
    onclick={() => transformManager.autoEnhance()}
  >
    {$t(transformManager.isAutoEnhancing ? 'editor_auto_processing' : 'editor_auto_enhance')}
  </button>
  {#each [{ name: 'light', keys: PHOTO_LIGHT_KEYS }, { name: 'color', keys: PHOTO_COLOR_KEYS }] as group (group.name)}
    <div class="mt-5 flex items-center justify-between gap-2">
      <h2 class="font-semibold">{$t(`editor_${group.name}`)}</h2>
      <button
        type="button"
        class="text-xs text-immich-dark-primary"
        onclick={() => transformManager.resetAdjustments(group.name as 'light' | 'color')}
      >
        {$t(`editor_reset_${group.name}`)}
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
