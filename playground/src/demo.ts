import type { Channel, EntryPage, FeedItem, FeedSubscription } from './api';
import type { GalaxyLayout } from './galaxy';

const palette = ['#edff72', '#f7a75b', '#a5d6cb', '#db89ae', '#8aa6ff', '#dfd170', '#c2a5ec', '#75b9e1'];
const titles = [
  'The Sprightly Civil Servant', '壊れた風景', 'Skale Tracker 0.81', 'OP-NEON LIGHT', 'Data and Signal',
  '個人サイト観測記録', 'Tiny World Wide Web', '夜のアーカイブ', 'Pixel Radio', 'Moving Image Notes',
  '手製本とリソグラフ', 'Old Web Garden', '記号の標本室', 'Archive of Play', '泡のような音楽',
  'Web日記の記憶', 'Low Poly Laboratory', 'Garden of Links', '見えない映画', '小さなコンピュータ博物館',
];
const kinds = ['VIDEO', 'AUDIO', 'IMAGE', 'ARTICLE'] as const;
const channels: Channel[] = [
  { id: 1, title: '映像', count: 6 }, { id: 2, title: '音楽', count: 6 }, { id: 3, title: '美術', count: 6 },
  { id: 4, title: '文学', count: 5 }, { id: 5, title: '技術', count: 5 }, { id: 6, title: 'アーカイブ', count: 5 },
];

function thumbnail(index: number, title: string) {
  const hue = palette[index % palette.length];
  const shape = index % 3 === 0
    ? `<circle cx="150" cy="120" r="72" fill="${hue}"/><circle cx="150" cy="120" r="28" fill="#10172d"/>`
    : index % 3 === 1
      ? `<path d="M24 184 112 32l66 98 38-54 62 108z" fill="${hue}"/><path d="m0 201 300-30v69H0z" fill="#f7a75b"/>`
      : `<path d="M48 30h205v172H48z" fill="${hue}"/><path d="M64 48h172v98H64z" fill="#10172d"/><path d="M64 160h120v6H64zM64 174h170v5H64z" fill="#10172d"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="240" viewBox="0 0 300 240"><rect width="300" height="240" fill="#10172d"/><path d="M0 0h300v240H0z" fill="#ffffff" opacity=".035"/>${shape}<text x="14" y="222" fill="#fff" font-family="monospace" font-size="12">${title.replace(/[&<>"']/g, '')}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function wavUrl() {
  const sampleRate = 8000; const length = sampleRate; const bytes = new ArrayBuffer(44 + length * 2); const view = new DataView(bytes);
  const write = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); write(8, 'WAVE'); write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, length * 2, true);
  for (let index = 0; index < length; index++) view.setInt16(44 + index * 2, Math.sin(index / sampleRate * Math.PI * 2 * 440) * 3500 * (1 - index / length), true);
  let binary = ''; for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return `data:audio/wav;base64,${btoa(binary)}`;
}

const audioSample = wavUrl();
const entries: FeedItem[] = Array.from({ length: 64 }, (_, index) => {
  const kind = kinds[index % kinds.length]; const title = titles[index % titles.length]; const category = channels[index % channels.length];
  return {
    id: String(index + 1), title, url: `#demo/${index + 1}`, summary: `これは公開デモ用に生成したサンプルです。実際の購読データや外部コンテンツは含みません。${title}`,
    publishedAt: new Date(Date.UTC(2000 + index % 27, index % 12, index % 27 + 1)).toISOString(), status: 'unread', starred: false, tags: ['sample', category.title],
    feedId: 1, feedTitle: 'B-feed Demo Archive', feedUrl: '#demo-feed', channelId: category.id, channelTitle: category.title, kind,
    enclosures: kind === 'AUDIO' ? [{ url: audioSample, mime_type: 'audio/wav' }] : [], thumbnail: thumbnail(index, title),
  };
});

const feeds: FeedSubscription[] = [{ id: 1, title: 'B-feed Demo Archive', feedUrl: 'demo://synthetic', siteUrl: '#demo', disabled: false, category: null }];

const galaxyStorageKey = 'bfeed-demo-galaxy';
function loadDemoGalaxy(): GalaxyLayout {
  return JSON.parse(localStorage.getItem(galaxyStorageKey) ?? '{"revision":0,"systems":[]}');
}

export async function demoRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method?.toUpperCase() || 'GET'; const [pathname, query = ''] = path.split('?'); const params = new URLSearchParams(query);
  if (pathname === '/galaxy') {
    const saved = loadDemoGalaxy();
    if (method === 'GET') return saved as T;
    const layout: GalaxyLayout = JSON.parse(String(init?.body));
    if (layout.revision !== saved.revision) throw new Error('別の画面で銀河が更新されました。再読み込みしてください');
    const updated = { ...layout, revision: layout.revision + 1 };
    localStorage.setItem(galaxyStorageKey, JSON.stringify(updated));
    return updated as T;
  }
  if (pathname === '/status') return { connected: true, username: 'PUBLIC DEMO' } as T;
  if (pathname === '/galaxy/counters') return {
    reads: { 1: entries.filter((entry) => entry.status === 'read').length },
    unreads: { 1: entries.filter((entry) => entry.status === 'unread').length },
  } as T;
  if (pathname === '/channels') return { channels } as T;
  if (pathname === '/feeds') return feeds as T;
  if (pathname === '/entries' && method === 'GET') {
    const categoryId = params.get('category_id'); const search = (params.get('search') || '').toLocaleLowerCase();
    const feedId = params.get('feed_id');
    const status = params.get('status') || 'all';
    const after = Number(params.get('published_after')) || -Infinity;
    const before = Number(params.get('published_before')) || Infinity;
    const systemId = params.get('system_id');
    const systems = systemId ? loadDemoGalaxy().systems : [];
    const members = systemId === 'unclassified'
      ? feeds.filter((feed) => !systems.some((system) => system.feedIds.includes(feed.id))).map((feed) => feed.id)
      : systems.find((system) => system.id === systemId)?.feedIds ?? [];
    const filtered = entries.filter((entry) => (!systemId || (entry.feedId !== null && members.includes(entry.feedId))) && (!categoryId || entry.channelId === Number(categoryId)) && (!feedId || entry.feedId === Number(feedId)) && (!search || `${entry.title} ${entry.summary}`.toLocaleLowerCase().includes(search))
      && (status === 'all' || status === 'starred' ? status !== 'starred' || entry.starred : entry.status === status)
      && Date.parse(entry.publishedAt) / 1000 >= after && Date.parse(entry.publishedAt) / 1000 < before);
    const offset = Number(params.get('offset') || 0); const limit = Number(params.get('limit') || 80); const items = filtered.slice(offset, offset + limit);
    return { items, total: filtered.length, offset, limit, hasMore: offset + items.length < filtered.length } satisfies EntryPage as T;
  }
  if (pathname === '/random') {
    const feedId = params.get('feed_id'); const categoryId = params.get('category_id'); const search = (params.get('search') || '').toLocaleLowerCase(); const status = params.get('status') || 'all';
    const filtered = entries.filter((entry) => (!feedId || entry.feedId === Number(feedId)) && (!categoryId || entry.channelId === Number(categoryId))
      && (!search || `${entry.title} ${entry.summary}`.toLocaleLowerCase().includes(search))
      && (status === 'all' || status === 'starred' ? status !== 'starred' || entry.starred : entry.status === status));
    if (!filtered.length) throw new Error('この条件の記事はありません');
    return filtered[Math.floor(Math.random() * filtered.length)] as T;
  }
  if (/^\/entries\/\d+$/.test(pathname) && method === 'PATCH') {
    const id = pathname.split('/').at(-1); const entry = entries.find((item) => item.id === id); if (entry && init?.body) Object.assign(entry, JSON.parse(String(init.body)));
    return { ok: true } as T;
  }
  if (pathname === '/refresh') return { ok: true } as T;
  if (/^\/entries\/\d+\/read$/.test(pathname) && method === 'PUT') return { ok: true } as T;
  throw new Error('この操作は公開デモでは利用できません');
}
