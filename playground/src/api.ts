export type MediaKind = 'VIDEO' | 'AUDIO' | 'IMAGE' | 'ARTICLE';

export type FeedItem = {
  id: string;
  title: string;
  url: string;
  summary: string;
  publishedAt: string;
  status: 'read' | 'unread';
  starred: boolean;
  tags: string[];
  feedId: number | null;
  feedTitle: string;
  feedUrl: string;
  channelId: number | null;
  channelTitle: string;
  kind: MediaKind;
  enclosures: { url: string; mime_type: string; size?: number }[];
  thumbnail: string | null;
};

export type Channel = { id: number; title: string; count: number };
export type FeedSubscription = { id: number; title: string; feedUrl: string; siteUrl: string; disabled: boolean; category: { id: number; title: string } | null; parsingErrorCount?: number; lastChecked?: string };
export type EntryPage = { items: FeedItem[]; total: number; offset: number; limit: number; hasMore: boolean };
export type EntryStatus = 'all' | 'unread' | 'read' | 'starred';

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  if (import.meta.env.MODE === 'demo') {
    const { demoRequest } = await import('./demo');
    return demoRequest<T>(path, init);
  }
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || `APIエラー (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function listEntries(categoryId: number | null, search: string, offset: number, limit: number, status: EntryStatus = 'all', feedId: number | null = null, systemId?: string, period?: { after?: number; before?: number }) {
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit), status });
  if (systemId) params.set('system_id', systemId);
  if (period?.after) params.set('published_after', String(period.after));
  if (period?.before) params.set('published_before', String(period.before));
  if (categoryId !== null) params.set('category_id', String(categoryId));
  if (feedId !== null) params.set('feed_id', String(feedId));
  if (search) params.set('search', search);
  return api<EntryPage>(`/entries?${params}`);
}

export function getRandom(categoryId: number | null, search: string, status: EntryStatus = 'all', feedId: number | null = null) {
  const params = new URLSearchParams();
  if (categoryId !== null) params.set('category_id', String(categoryId));
  if (feedId !== null) params.set('feed_id', String(feedId));
  if (search) params.set('search', search);
  params.set('status', status);
  return api<FeedItem>(`/random?${params}`);
}

export function jsonPost<T>(path: string, body: unknown) {
  return api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

export function listFeeds() { return api<FeedSubscription[]>('/feeds'); }
export function addFeed(url: string, categoryId: number | null = null) { return jsonPost<FeedSubscription>('/feeds', { url, category_id: categoryId }); }
export function setFeedDisabled(id: number, disabled: boolean) {
  return api<FeedSubscription>(`/feeds/${id}/disabled`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disabled }) });
}
export function setFeedCategory(id: number, categoryId: number) {
  return api<FeedSubscription>(`/feeds/${id}/category`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category_id: categoryId }) });
}

export function updateEntry(id: string, values: { status?: 'read' | 'unread'; starred?: boolean }) {
  return api<void>(`/entries/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) });
}

export function refreshFeeds() { return api<{ ok: boolean }>('/refresh', { method: 'POST' }); }
export function refreshFeed(id: number) { return api<{ ok: boolean }>(`/feeds/${id}/refresh`, { method: 'POST' }); }
