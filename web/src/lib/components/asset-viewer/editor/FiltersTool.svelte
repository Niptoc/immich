<script lang="ts">
  import { transformManager } from '#lib/managers/edit/transform-manager.svelte.ts';
  import { PHOTO_FILTERS } from '@immich/sdk';
  import { t } from 'svelte-i18n';
  import AdjustmentSlider from './AdjustmentSlider.svelte';
  import FilterPreview from './FilterPreview.svelte';
</script>

<div class="px-4 pb-4">
  <div class="mt-4 grid grid-cols-2 gap-3">
    {#each PHOTO_FILTERS as filter (filter)}
      <button
        type="button"
        class={[
          'rounded-lg border p-2 text-sm',
          transformManager.adjustments.filter === filter ? 'border-immich-dark-primary' : 'border-white/30',
        ]}
        aria-pressed={transformManager.adjustments.filter === filter}
        onclick={() => transformManager.setFilter(filter)}
      >
        <FilterPreview {filter} label={$t(`editor_filter_${filter}`)} />
        <span class="mt-2 block">{$t(`editor_filter_${filter}`)}</span>
      </button>
    {/each}
  </div>
  {#if transformManager.adjustments.filter !== 'original'}
    <AdjustmentSlider
      id="editor-filter-intensity"
      label={$t('editor_filter_intensity')}
      value={transformManager.adjustments.intensity}
      min={0}
      max={100}
      oninput={(value) => transformManager.setFilterIntensity(value)}
      oncommit={() => transformManager.commitGesture()}
    />
  {/if}
</div>
