import type { Catalog, CollectionKind, CollectionRef, Link, Track } from "./source";
import {
  CatalogClient, CatalogError, chartID, chartNumber, describe, distinct, id,
  limitOf, offsetOf, row, rows, shareURL, text, type Query, type Row,
} from "./transport";

const v3 = "https://mobiles.kugou.com/api/v3/";
const web = "https://www.kugou.com";
const lists = { playlist: "special", artist: "singer", album: "album" } as const;
const maxSongs = 100;
const shareHosts = ["www.kugou.com", "m.kugou.com", "kugou.com"];

function cover(value: unknown): string | undefined {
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
  return { kind, id: number, title, count, subtitle, artwork: cover(item.imgurl) };
}

function chart(item: Row): CollectionRef | undefined {
  const number = chartID(item.rankid);
  const title = text(item.rankname);
  if (!number || !title) return;
  return { kind: "playlist", id: number, title, count: 0, subtitle: "酷狗榜单", artwork: cover(item.imgurl) };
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
export class KugouCatalog implements Catalog {
  readonly describe = describe;
  private readonly client: CatalogClient;
  // Only recent metadata is needed to turn an explicit user click into a
  // link to the official song page. Never put link fragments in the queue.
  private readonly recent = new Map<number, Item>();

  constructor(client: CatalogClient) { this.client = client; }
  clear() { this.recent.clear(); }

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
      this.recent.set(number, { track: { ...value }, code: songCode(item.hash) });
    }
    while (this.recent.size > 512) this.recent.delete(this.recent.keys().next().value!);
    return results;
  }

  async charts(signal: AbortSignal) {
    const data = row(await this.data("rank/list", { plat: 0 }, signal));
    return distinct(rows(data.info, 250).map(chart));
  }

  async recommendations(limit: number, _category: string | undefined, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const size = limitOf(limit);
    if (!size) return [];
    const result = await this.client.get("https://m.kugou.com/plist/index", { json: "true", page: 1 }, signal);
    const list = row(row(result.plist).list);
    return distinct(rows(list.info, 200).map(item => collection(item, "playlist"))).slice(0, size);
  }

  private async search(keyword: string, kind: Link["kind"], offset: number, limit: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const query = text(keyword, 128);
    const start = offsetOf(offset);
    const size = limitOf(limit);
    if (!query || !size) return [];
    const name = kind === "song" ? "song" : lists[kind];
    const get = async (page: number) => {
      const payload = await this.data("search/" + name, { keyword: query, page, pagesize: size }, signal);
      this.client.assertOnline(signal, epoch);
      // The singer suggestion endpoint returns an unpaged array.
      return Array.isArray(payload) ? rows(payload, 100).slice(start, start + size) : rows(row(payload).info, 200);
    };
    if (kind === "artist") return get(1);
    const page = Math.floor(start / size) + 1;
    const skip = start % size;
    let items = await get(page);
    if (skip && items.length >= size) {
      this.client.assertOnline(signal, epoch);
      items = items.concat(await get(page + 1));
    }
    return items.slice(skip, skip + size);
  }

  async searchSongs(keyword: string, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const items = await this.search(keyword, "song", offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    return this.remember(items);
  }

  async searchCollections(keyword: string, kind: CollectionKind, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const items = await this.search(keyword, kind, offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    return distinct(items.map(item => collection(item, kind)));
  }

  async songs(list: CollectionRef, signal: AbortSignal, details?: (value: CollectionRef) => void) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const rank = list.kind === "playlist" ? chartNumber(list.id) : undefined;
    const number = rank ?? id(list.id);
    if (!number || (list.source && list.source !== "kugou")) throw new CatalogError("missing");
    const kind = rank ? "rank" : lists[list.kind];
    const selector = { [kind + "id"]: number };
    const data = row(await this.data(kind + "/song", { ...selector, page: 1, pagesize: maxSongs }, signal));
    this.client.assertOnline(signal, epoch);
    const entries = rows(data.info, 200).slice(0, maxSongs);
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
    const result = this.remember(entries, header);
    details?.({ ...header, count: id(data.total) ?? (header.count || result.length) });
    this.client.assertOnline(signal, epoch);
    return result;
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
      const data = row(await this.data("album/song", { albumid: album, page: 1, pagesize: maxSongs }, signal));
      this.client.assertOnline(signal, epoch);
      const matches = rows(data.info, 200).filter(item => id(item.album_id) === album && songCode(item.hash) === code);
      if (matches.length !== 1 || !this.remember(matches).length) throw new CatalogError("missing");
      return { kind: "song", id: id(matches[0].album_audio_id)! };
    }
    throw new CatalogError("link");
  }

  url(kind: Link["kind"], number: number) {
    const rank = kind === "playlist" ? chartNumber(number) : undefined;
    if (rank) return "https://m.kugou.com/rank/info/?rankid=" + rank;
    if (!id(number)) return;
    if (kind === "song") {
      const item = this.recent.get(number);
      if (item?.code && item.track.albumID) return web + "/song/#hash=" + item.code + "&album_id=" + item.track.albumID;
      return;
    }
    const path = { playlist: "special/single", artist: "singer/home", album: "album/single" }[kind];
    return web + "/yy/" + path + "/" + number + ".html";
  }
}
