export function collageSelectionError(
  assets: Array<{ id: string; isImage: boolean; isTrashed: boolean; isOffline?: boolean }>,
): 'limit' | 'invalid' | undefined {
  if (assets.length > 10) return 'limit';
  if (assets.length === 0 || assets.some((a) => !a.isImage || a.isTrashed || a.isOffline)) return 'invalid';
}
