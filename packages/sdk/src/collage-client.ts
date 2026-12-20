import { defaults } from './fetch-client.js';
import type {
  CollageCatalog,
  CollageDocument,
  CollageOperation,
  CollageTheme,
  CollageThemeItem,
  CollageBackgroundItem,
} from './collage.js';

/** Small hand-written facade; generated OpenAPI methods remain in fetch-client.ts. */
async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const response = await (defaults.fetch ?? fetch)(
    `${defaults.baseUrl}/collages${path}`,
    {
      method,
      headers: {
        ...defaults.headers,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(
      Array.isArray(error.message)
        ? error.message.join('\n')
        : error.message || `Erreur ${response.status}`,
    );
  }
  return response.status === 204
    ? (undefined as T)
    : await response
        .text()
        .then((s) => (s ? (JSON.parse(s) as T) : (undefined as T)));
}
export const collageApi = {
  url: (path: string) => `${defaults.baseUrl}/collages${path}`,
  open: (assetIds: string[]) =>
    request<CollageCatalog>('/open', 'POST', { assetIds }),
  saveTheme: (
    definition: CollageTheme,
    id?: string,
    expectedRevision?: string,
  ) =>
    request<CollageThemeItem>(
      id ? `/themes/${id}` : '/themes',
      id ? 'PUT' : 'POST',
      { definition, expectedRevision },
    ),
  removeTheme: (id: string) => request<void>(`/themes/${id}`, 'DELETE'),
  rate: (id: string, rating: number) =>
    request<void>(`/themes/${id}/rating`, 'PUT', { rating }),
  addResource: (data: string, name?: string) =>
    request<{ id: string }>('/resources', 'POST', { data, name }),
  backgrounds: () => request<CollageBackgroundItem[]>('/backgrounds'),
  renameBackground: (id: string, name: string) =>
    request<void>(`/backgrounds/${id}`, 'PUT', { name }),
  removeBackground: (id: string) =>
    request<void>(`/backgrounds/${id}`, 'DELETE'),
  publishBackground: (id: string) =>
    request<CollageBackgroundItem>(`/backgrounds/${id}/publication`, 'POST'),
  importTheme: (bundle: unknown) =>
    request<CollageThemeItem>('/themes/import', 'POST', bundle),
  exportTheme: (id: string) => request<unknown>(`/themes/${id}/export`),
  start: (id: string, document: CollageDocument, acceptedWarnings: boolean) =>
    request<CollageOperation>('/operations', 'POST', {
      id,
      document,
      acceptedWarnings,
    }),
  run: (id: string) =>
    request<CollageOperation>(`/operations/${id}/run`, 'POST'),
  status: (id: string) => request<CollageOperation>(`/operations/${id}`),
  cancel: (id: string) =>
    request<CollageOperation>(`/operations/${id}/cancel`, 'POST'),
  publish: async (id: string, published: boolean) => {
    const response = await (defaults.fetch ?? fetch)(
      `${defaults.baseUrl}/admin/collages/themes/${id}/publication`,
      {
        method: 'PUT',
        credentials: 'include',
        headers: {
          ...defaults.headers,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ published }),
      },
    );
    if (!response.ok) throw new Error('Publication refusée.');
    return (await response.json()) as CollageThemeItem;
  },
};
