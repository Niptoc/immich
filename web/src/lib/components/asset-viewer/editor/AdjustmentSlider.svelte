<script lang="ts">
  import { t } from 'svelte-i18n';

  interface Props {
    id: string;
    label: string;
    value: number;
    min?: number;
    max?: number;
    oninput: (value: number) => void;
    oncommit?: () => void;
    onreset?: () => void;
  }
  let { id, label, value, min = -100, max = 100, oninput, oncommit, onreset }: Props = $props();
</script>

<div class="mt-4">
  <div class="flex items-center justify-between gap-2">
    <label for={id} class="text-sm">{label}</label>
    <input
      id={`${id}-value`}
      aria-label={label}
      type="number"
      {min}
      {max}
      step="1"
      {value}
      class="w-20 rounded-sm border border-white/30 bg-transparent p-1 text-right"
      oninput={(event) => oninput(event.currentTarget.valueAsNumber)}
      onchange={oncommit}
      onblur={(event) => {
        event.currentTarget.value = String(value);
        oncommit?.();
      }}
    />
  </div>
  <div class="relative mt-2">
    {#if min < 0}<span
        class="pointer-events-none absolute top-0 left-1/2 h-4 border-l border-white/50"
        aria-hidden="true"
      ></span>{/if}
    <input
      {id}
      type="range"
      {min}
      {max}
      step="1"
      {value}
      class="relative w-full accent-immich-primary"
      oninput={(event) => oninput(event.currentTarget.valueAsNumber)}
      onchange={oncommit}
      onblur={oncommit}
      onpointerup={oncommit}
    />
  </div>
  {#if onreset}
    <button
      type="button"
      class="mt-1 text-xs text-immich-primary dark:text-immich-dark-primary"
      aria-label={`${$t('reset')} ${label}`}
      onclick={onreset}>{$t('reset')}</button
    >
  {/if}
</div>
