import type { CollectionKind, CollectionRef, Link, Show, SourceCatalog, SourcePageRows, Track } from "./source";
import { matchingLabels, suggestionText } from "./suggestions";
import { collectSongs, maximum, pageSize } from "./collection";
import {
  CatalogClient, CatalogError, chartID, chartNumber, describe, distinct, id,
  limitOf, offsetOf, row, rows, shareURL, text, type Query, type Row,
} from "./transport";

const v3 = "https://mobiles.kugou.com/api/v3/";
const web = "https://www.kugou.com";
export const categories = ["全部", "华语", "欧美", "日语", "韩语", "粤语", "国风", "流行", "摇滚", "民谣", "电音", "纯音乐", "影视原声", "运动", "学习", "睡前"] as const;
const lists = { playlist: "special", artist: "singer", album: "album" } as const;

export const shareHosts = ["www.kugou.com", "m.kugou.com", "kugou.com"] as const;

export function cover(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1024) return;
  const match = /^https?:\/\/(?:imge|imgessl)\.kugou\.com(\/(?:stdmusic|soft\/collection|mcommon)\/[A-Za-z0-9_{}./-]+\.(?:jpg|jpeg|png|webp))(?:\?[^#]*)?$/i.exec(value);
  if (!match || match[1].includes("..")) return;
  const path = match[1].replace("{size}", "400");
  if (!/[{}]/.test(path)) return "https://imgessl.kugou.com" + path;
}

function collection(item: Row, kind: CollectionKind): CollectionRef | undefined {
  const number = id(item[lists[kind] + "id"]);
  const title = text(item[lists[kind] + "name"]);
  if (!number || !title) return;
  const count = id(item.songcount) ?? 0;
  const subtitle = kind === "artist" ? (count ? count + " 首歌曲" : "歌手") :
    kind === "album" ? text(item.singername) || "专辑" : text(item.nickname ?? item.username) || "酷狗音乐";
  return { source: "kugou", kind, id: number, title, count, subtitle, artwork: cover(item.imgurl) };
}

function chart(item: Row): CollectionRef | undefined {
  const number = chartID(item.rankid);
  const title = text(item.rankname);
  if (!number || !title) return;
  return { source: "kugou", kind: "playlist", id: number, title, count: 0, subtitle: "酷狗榜单", artwork: cover(item.imgurl) };
}

function songCode(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{32}$/i.test(value) ? value.toUpperCase() : undefined;
}

/** A song's album_audio_id distinguishes editions that share one audio_id. */
function track(item: Row, parent?: CollectionRef): Track | undefined {
  const number = id(item.album_audio_id);
  const file = text(item.filename, 512);
  const split = file.indexOf(" - ");
  const title = text(item.songname) || text(split >= 0 ? file.slice(split + 3) : file);
  if (!number || !title) return;
  const authors = Array.isArray(item.authors) ? item.authors.slice(0, 20).map(row) : [];
  const artist = text(item.singername) || text(authors.map(a => text(a.author_name)).filter(Boolean).join(" / ")) ||
    (split > 0 ? text(file.slice(0, split)) : "") || (parent?.kind === "artist" ? parent.title : "") || "未知歌手";
  const albumID = id(item.album_id) ?? (parent?.kind === "album" ? parent.id : undefined);
  const duration = id(item.duration) ?? 0;
  return {
    id: "kugou:" + number, title, artist, albumID,
    artistID: id(authors[0]?.author_id) ?? id(item.singerid) ?? (parent?.kind === "artist" ? parent.id : undefined),
    album: text(item.album_name) || (parent?.kind === "album" ? parent.title : ""),
    duration: duration <= 86400 ? duration : 0,
    artwork: cover(row(item.trans_param).union_cover) ?? (parent?.kind === "album" ? parent.artwork : undefined),
  };
}

type Item = { track: Track; code?: string };
export class KugouCatalog implements SourceCatalog {
  readonly describe = describe;
  private readonly client: CatalogClient;
  // Only recent metadata is needed to turn an explicit user click into a
  // link to the official song page. Never put link fragments in the queue.
  private readonly recent = new Map<number, Item>();

  private readonly links = new Map<number, { album: number; code: string }>();
  private readonly spoken = new Map<string, CollectionRef>();

  constructor(client: CatalogClient) { this.client = client; }
  clear() { this.recent.clear(); this.links.clear(); this.spoken.clear(); }

  private async data(path: string, query: Query, signal: AbortSignal) {
    const body = await this.client.get(v3 + path, { format: "json", ...query }, signal);
    if (body.status !== 1 || body.errcode !== 0 || !body.data) throw new CatalogError();
    return body.data;
  }

  private remember(items: Row[], parent?: CollectionRef): Track[] {
    const results: Track[] = [];
    const seen = new Set<number>();
    for (const item of items) {
      const number = id(item.album_audio_id);
      if (!number || seen.has(number)) continue;
      const value = track(item, parent);
      if (!value) continue;
      seen.add(number);
      results.push(value);
      this.recent.delete(number);
      const code = songCode(item.hash);
      this.recent.set(number, { track: { ...value }, code });
      if (parent && code && value.albumID) {
        this.links.delete(number);
        this.links.set(number, { album: value.albumID, code });
      }
    }
    while (this.links.size > maximum) this.links.delete(this.links.keys().next().value!);
    while (this.recent.size > 512) this.recent.delete(this.recent.keys().next().value!);
    return results;
  }

  async charts(signal: AbortSignal) {
    const data = row(await this.data("rank/list", { plat: 0 }, signal));
    return distinct(rows(data.info, 250).map(chart));
  }

  async chartHome(signal: AbortSignal) {
    const groups = [
      { title: "新歌与热门", pattern: /新歌|飙升|热歌|TOP500/i },
      { title: "地区榜", pattern: /内地|港台|粤语|欧美|日本|韩国|华语|日语|韩语/ },
      { title: "风格榜", pattern: /摇滚|民谣|电音|国潮|国风|纯音乐|说唱|古典|DJ|音乐剧|影视/ },
      { title: "酷狗榜单", pattern: /.*/ },
    ];
    const sections = groups.map(({ title }) => ({ title, lists: [] as CollectionRef[] }));
    for (const list of await this.charts(signal)) {
      const index = groups.findIndex(group => group.pattern.test(list.title));
      if (sections[index].lists.length < 12) sections[index].lists.push(list);
    }
    return sections.filter(section => section.lists.length);
  }

  async featured(kind: "album" | "artist", signal: AbortSignal) {
    const data = row(kind === "album"
      ? await this.data("album/list", { type: 1, page: 1, pagesize: 12 }, signal)
      : await this.data("singer/list", { classid: 1, page: 1, pagesize: 12 }, signal));
    return distinct(rows(data.info, 100).map(item => collection(item, kind))).slice(0, 12);
  }

  async coverFor(track: Track, signal: AbortSignal) {
    this.client.assertOnline(signal);
    if (!/^kugou:[1-9]\d*$/.test(track.id)) return;
    if (track.artwork) return cover(track.artwork);
    const album = id(track.albumID);
    if (!album) return;
    const data = row(await this.data("album/info", { albumid: album }, signal));
    if (id(data.albumid) === album) return cover(data.imgurl);
  }

  async recommendations(limit: number, category: string | undefined, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const size = limitOf(limit);
    if (!size) return [];
    if (category && category !== "全部") {
      if (!categories.some(value => value === category)) throw new CatalogError("missing");
      return (await this.searchCollections(category, "playlist", 0, size, signal)).rows;
    }
    const result = await this.client.get("https://m.kugou.com/plist/index", { json: "true", page: 1 }, signal);
    const list = row(row(result.plist).list);
    return distinct(rows(list.info, 200).map(item => collection(item, "playlist"))).slice(0, size);
  }

  private async search(keyword: string, kind: Link["kind"], offset: number, limit: number,
                       signal: AbortSignal): Promise<SourcePageRows<Row>> {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const query = text(keyword, 128);
    const start = offsetOf(offset);
    const size = limitOf(limit);
    if (!query || !size) return { rows: [], more: false, nextOffset: start };
    const name = kind === "song" ? "song" : lists[kind];
    const get = async (page: number, pagesize: number) => {
      const payload = await this.data("search/" + name, { keyword: query, page, pagesize }, signal);
      this.client.assertOnline(signal, epoch);
      if (Array.isArray(payload)) return { all: true, items: rows(payload, 100), total: payload.length };
      const data = row(payload);
      return { all: false, items: rows(data.info, 200), total: id(data.total) };
    };
    const page = kind === "artist" ? 1 : Math.floor(start / size) + 1;
    const result = await get(page, size);
    // Singer suggestions arrive as one unpaged array. The other searches use
    // remote page numbers. A service may also cap the requested page length.
    const span = !result.all && result.items.length && result.items.length < size &&
      result.total !== undefined && (page - 1) * size + result.items.length < result.total
      ? result.items.length : size;
    const target = result.all ? 1 : Math.floor(start / span) + 1;
    const first = target === page ? result : await get(target, span);
    const skip = first.all ? start : start % span;
    const items = first.items.slice(skip, skip + span);
    const end = start + items.length;
    let more = first.total !== undefined ? end < first.total : first.items.length >= span;
    if (skip && !first.all && items.length && items.length < span && more) {
      // If only the second half of a nonaligned request fails, keep the first
      // half and resume at its raw end. Cancellation must still reject it.
      try {
        const second = await get(target + 1, span);
        items.push(...second.items.slice(0, span - items.length));
        more = second.total !== undefined ? start + items.length < second.total : items.length === span;
      } catch {
        this.client.assertOnline(signal, epoch);
      }
    }
    const nextOffset = start + items.length;
    return { rows: items, nextOffset, more: !!items.length && more && nextOffset <= 100_000 };
  }

  async searchSongs(keyword: string, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const { rows, ...cursor } = await this.search(keyword, "song", offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    return { rows: this.remember(rows), ...cursor };
  }

  async suggest(keyword: string, signal: AbortSignal) {
    const epoch = this.client.epoch, query = suggestionText(keyword);
    const { rows: items } = await this.search(query, "song", 0, 8, signal);
    this.client.assertOnline(signal, epoch);
    // Project the same edition as a full search, without evicting share links.
    return matchingLabels(query, items.flatMap(item => {
      const value = track(item);
      return value ? [[value.title, value.artist === "未知歌手" ? "" : value.artist, value.album]] : [];
    }));
  }

  async searchCollections(keyword: string, kind: CollectionKind, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const { rows, ...cursor } = await this.search(keyword, kind, offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    return { rows: distinct(rows.map(item => collection(item, kind))), ...cursor };
  }

  // Kugou's album search distinguishes spoken shows (category 2) from
  // music. Keep the provider album ID so episodes open in the official app.
  async spokenAlbums(query: string, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const { rows, ...cursor } = await this.search(query, "album", offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    const lists = distinct(rows.filter(item => id(item.category) === 2).map(item => collection(item, "album")));
    return { ...cursor, rows: lists };
  }

  async shows(query: string | undefined, offset: number, signal: AbortSignal): Promise<SourcePageRows<Show>> {
    const epoch = this.client.epoch;
    const name = query?.trim() || "播客";
    const { rows, ...cursor } = await this.spokenAlbums(name, offset, 30, signal);
    this.client.assertOnline(signal, epoch);
    return { ...cursor, rows: rows.map(list => {
      const key = "album-" + list.id;
      this.spoken.delete(key);
      this.spoken.set(key, list);
      if (this.spoken.size > 256) this.spoken.delete(this.spoken.keys().next().value!);
      return { id: key, title: list.title, subtitle: list.subtitle };
    }) };
  }

  async show(key: string, offset: number, signal: AbortSignal): Promise<SourcePageRows<Track>> {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch, album = this.spoken.get(key);
    const start = offsetOf(offset), size = 30;
    if (!album || start % size) throw new CatalogError("missing");
    const data = row(await this.data("album/song", { albumid: album.id, page: 1 + start / size, pagesize: size }, signal));
    this.client.assertOnline(signal, epoch);
    if (data.albumid != null && id(data.albumid) !== album.id) throw new CatalogError("missing");
    const page = rows(data.info, 100).slice(0, size);
    const tracks = this.remember(page.filter(item => id(item.album_id) === album.id), album);
    const nextOffset = start + page.length, total = id(data.total);
    return { rows: tracks, nextOffset, more: page.length === size && (!total || nextOffset < total) && nextOffset <= 100_000 };
  }

  async songs(list: CollectionRef, signal: AbortSignal, details?: (value: CollectionRef) => void) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const rank = list.kind === "playlist" ? chartNumber(list.id) : undefined;
    const number = rank ?? id(list.id);
    if (!number || (list.source !== undefined && list.source !== "kugou")) throw new CatalogError("missing");
    const kind = rank ? "rank" : lists[list.kind];
    const selector = { [kind + "id"]: number };
    const current = () => this.client.assertOnline(signal, epoch);
    const get = async (page: number) => {
      const raw = row(await this.data(kind + "/song", { ...selector, page, pagesize: pageSize }, signal));
      current();
      const received = raw[kind + "id"];
      if (received != null && id(received) !== number) throw new CatalogError("missing");
      const items = rows(raw.info, 200);
      return { entries: items.slice(0, pageSize), raw: items.length, total: id(raw.total) };
    };
    const first = await get(1);
    let header = list;
    if (!rank && (details || !list.title)) {
      // A private or unavailable header must not invalidate visible tracks.
      const extra = await this.data(kind + "/info", selector, signal).catch(() => undefined);
      this.client.assertOnline(signal, epoch);
      const parsed = collection(row(extra), list.kind);
      if (parsed && parsed.id !== list.id) throw new CatalogError("missing");
      if (parsed) header = { ...list, ...parsed, artwork: parsed.artwork ?? list.artwork };
    } else if (rank && details && !list.artwork) {
      const all = await this.charts(signal);
      header = all.find(item => item.id === list.id) ?? list;
    }
    this.client.assertOnline(signal, epoch);
    details?.({ ...header, source: "kugou", count: first.total ?? (header.count || first.entries.length) });
    const result = await collectSongs(async (offset, seen) => {
      const { entries, raw, total } = offset ? await get(1 + offset / pageSize) : first;
      current();
      const tracks = this.remember(entries.filter(item => !seen.has("kugou:" + id(item.album_audio_id))), header);
      return { total, raw, tracks };
    }, current);
    current();
    return result;
  }

  async recording(number: number, signal: AbortSignal, album?: number) {
    this.client.assertOnline(signal);
    if (!id(number) || (album !== undefined && !id(album))) throw new CatalogError("missing");
    const recent = this.recent.get(number), link = this.links.get(number);
    if (recent?.code && (!album || recent.track.albumID === album)) {
      return [recent.code, number, recent.track.albumID ?? 0].join("_");
    }
    if (link && (!album || link.album === album)) return [link.code, number, link.album].join("_");
    if (!album) return;
    // A saved public ID identifies the album edition. Never search by title
    // or use a different edition when the in-memory hash cache has expired.
    const epoch = this.client.epoch;
    for (let offset = 0; offset < maximum; offset += pageSize) {
      const page = row(await this.data("album/song", {
        albumid: album, page: 1 + offset / pageSize, pagesize: pageSize,
      }, signal));
      this.client.assertOnline(signal, epoch);
      if (page.albumid != null && id(page.albumid) !== album) return;
      const entries = rows(page.info, pageSize);
      const matches = entries.filter(item => id(item.album_audio_id) === number && id(item.album_id) === album);
      if (matches.length > 1) return;
      const code = songCode(matches[0]?.hash);
      if (code) {
        this.links.set(number, { code, album });
        if (this.links.size > maximum) this.links.delete(this.links.keys().next().value!);
        return [code, number, album].join("_");
      }
      if (entries.length < pageSize || offset + entries.length >= (id(page.total) ?? maximum)) break;
    }
    return;
  }

  async song(number: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const item = this.recent.get(number);
    if (!item) throw new CatalogError("missing");
    return { ...item.track };
  }

  async resolveShare(value: string, signal: AbortSignal): Promise<Link | undefined> {
    this.client.assertOnline(signal);
    const url = shareURL(value, shareHosts);
    if (!url) return;
    const path = url.pathname;
    const match = /^\/(?:yy\/)?(special\/single|singer\/home|album\/single|plist\/list|singer\/info)\/([1-9]\d*)(?:\.html)?\/?$/.exec(path);
    if (match && !url.search && !url.hash) {
      const number = id(match[2]);
      if (number) return { kind: match[1].startsWith("singer") ? "artist" : match[1].startsWith("album") ? "album" : "playlist", id: number };
    }
    if (/^\/rank\/info\/?$/.test(path) && url.searchParams.getAll("rankid").length === 1) {
      const number = chartID(url.searchParams.get("rankid"));
      if (number) return { kind: "playlist", id: number };
    }
    if (/^\/song\/?$/.test(path) && !url.search && url.hash) {
      const fields = new URLSearchParams(url.hash.slice(1));
      const album = id(fields.get("album_id"));
      const code = songCode(fields.get("hash"));
      if (!code || !album || fields.getAll("hash").length !== 1 || fields.getAll("album_id").length !== 1) {
        throw new CatalogError("link");
      }
      // Match the exact edition via public album metadata. Neither the
      // submitted URL nor its fragment is requested from the network.
      const epoch = this.client.epoch;
      let match: Row | undefined;
      let total = 0;
      const pages = new Set<string>();
      for (let start = 0; start < maximum; start += pageSize) {
        const data = row(await this.data("album/song", { albumid: album, page: 1 + start / pageSize, pagesize: pageSize }, signal));
        this.client.assertOnline(signal, epoch);
        if (data.albumid != null && id(data.albumid) !== album) throw new CatalogError("missing");
        if (!total) total = id(data.total) ?? 0;
        if (total > maximum) throw new CatalogError("size");
        const entries = rows(data.info, 200);
        const signature = entries.map(item => id(item.album_audio_id) ?? 0).join(",");
        if (pages.has(signature)) throw new CatalogError("missing");
        pages.add(signature);
        for (const item of entries) {
          if (id(item.album_id) !== album || songCode(item.hash) !== code) continue;
          if (match && id(match.album_audio_id) !== id(item.album_audio_id)) throw new CatalogError("missing");
          match = item;
        }
        if (entries.length > pageSize) throw new CatalogError("invalid");
        if (total ? start + entries.length >= total : entries.length < pageSize) break;
        if (entries.length !== pageSize) throw new CatalogError("missing");
        if (start + entries.length >= maximum) throw new CatalogError("size");
      }
      if (!match || !this.remember([match]).length) throw new CatalogError("missing");
      return { kind: "song", id: id(match.album_audio_id)! };
    }
    throw new CatalogError("link");
  }

  url(kind: Link["kind"], number: number) {
    const rank = kind === "playlist" ? chartNumber(number) : undefined;
    if (rank) return "https://m.kugou.com/rank/info/?rankid=" + rank;
    if (!id(number)) return;
    if (kind === "song") {
      const item = this.recent.get(number);
      const link = this.links.get(number);
      const code = item?.code ?? link?.code, album = item?.code ? item.track.albumID : link?.album;
      if (code && album) return web + "/song/#hash=" + code + "&album_id=" + album;
      return;
    }
    const path = { playlist: "special/single", artist: "singer/home", album: "album/single" }[kind];
    return web + "/yy/" + path + "/" + number + ".html";
  }
}
