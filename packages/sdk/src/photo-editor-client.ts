import {
  defaults,
  type AssetEditsCreateDto,
  type AssetMediaResponseDto,
} from './fetch-client.js';
import type { PhotoRetouchResult } from './photo-adjustments.js';

export async function suggestPhotoRetouch(
  id: string,
  preview: string,
  signal: AbortSignal,
): Promise<PhotoRetouchResult> {
  const response = await (defaults.fetch ?? fetch)(
    `${defaults.baseUrl}/assets/${id}/edits/suggest`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { ...defaults.headers, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ preview }),
      signal,
    },
  );
  if (!response.ok) throw new Error('Unable to suggest photo retouch');
  return response.json();
}

export async function savePhotoEditorCopy(
  id: string,
  edits: AssetEditsCreateDto['edits'],
): Promise<AssetMediaResponseDto> {
  const response = await (defaults.fetch ?? fetch)(
    `${defaults.baseUrl}/assets/${id}/edits/copy`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        ...defaults.headers,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ edits }),
    },
  );
  if (!response.ok) throw new Error('Unable to save edited copy');
  return response.json();
}
