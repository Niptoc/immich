<script lang="ts">
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { IconButton, modalManager, toastManager } from '@immich/ui';
  import { mdiCollage } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { collageSelectionError } from './selection';

  let { assets }: { assets: Array<{ id: string; isImage: boolean; isTrashed: boolean; isOffline?: boolean }> } =
    $props();
  async function open() {
    const error = collageSelectionError(assets);
    if (error) {
      toastManager.warning($t(`photo_collage.selection_${error}`, { values: { count: assets.length } }));
      return;
    }
    const ids = [...new Set(assets.map((a) => a.id))];
    const { default: CollageModal } = await import('./CollageModal.svelte');
    await modalManager.show(CollageModal, { ids });
  }
</script>

{#if assets.length > 0 && authManager.authenticated && !authManager.isSharedLink}
  <IconButton
    shape="round"
    color="secondary"
    variant="ghost"
    icon={mdiCollage}
    aria-label={$t('photo_collage.create')}
    onclick={open}
  />
{/if}
