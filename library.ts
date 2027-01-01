import { Recordings, trackFrom } from "./recording";
import { Service, ServiceError } from "./service";
import type { CloudList, SourceActions, SourceOperation, Track } from "./source";
import { id, row, text } from "./transport";

type Mutation = "createPlaylist" | "renamePlaylist" | "deletePlaylist" | "addToPlaylist" | "removeFromPlaylist" | "movePlaylistTrack";

export const memberActions: readonly SourceOperation[] = [
  "playlists", "playlist", "liked", "like", "createPlaylist", "renamePlaylist", "deletePlaylist",
  "addToPlaylist", "removeFromPlaylist", "movePlaylistTrack", "recent", "played", "savePlaylist", "followArtist",
];

function index(n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 100_000) throw new ServiceError("format");
  return n;
}
function title(raw: string) {
  const name = raw.trim();
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(raw)) throw new ServiceError("format");
  return name;
}
function listID(raw: unknown) {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,96}$/.test(raw) || /^(?:null|undefined|0)$/.test(raw) ||
    (raw.startsWith("u") && !id(raw.slice(1)))) throw new ServiceError("format");
  return raw;
}
function cloudList(raw: unknown): CloudList {
  const p = row(raw), key = listID(p.id), name = text(p.name, 240);
  if (!name) throw new ServiceError("format");
  const owned = p.mine === true && /^u[1-9]\d{0,15}$/.test(key);
  return { id: key, title: name, count: id(p.trackCount) ?? 0, owned, fixed: !owned || p.fixed === true || key === "u2" };
}
function array(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) throw new ServiceError("format");
  if (raw.length > 10_000) throw new ServiceError("limit");
  return raw;
}
function page<T extends object>(all: T[], offset: number) {
  const rows = all.slice(index(offset), offset + 100).map(item => ({ ...item }));
  const nextOffset = offset + rows.length;
  return { rows, more: nextOffset < all.length, nextOffset };
}
type Snapshot<T> = { at: number; data: T[] };
function fresh<T>(snap?: Snapshot<T>) { return snap && Date.now() - snap.at < 60_000 ? snap.data : undefined; }

export class CloudLibrary {
  private lists?: Snapshot<CloudList>;
  private songs?: Snapshot<Track> & { id: string };
  private recent?: Snapshot<Track>;
  private hearts?: Snapshot<Track>;
  private readonly versions = new WeakMap<Track[], number>();
  private revision = 0;
  private writing = false;

  constructor(private service: Service, private recordings: Recordings) {
    service.onReset(() => { this.clear(); this.writing = false; });
  }

  private clear() {
    this.revision++;
    this.lists = this.songs = undefined;
    this.recent = this.hearts = undefined;
  }

  private check(revision: number, signal: AbortSignal) {
    if (revision !== this.revision || signal.aborted) throw new ServiceError("interrupted");
    if (!this.service.connected()) throw new ServiceError("signIn");
  }

  private async listRows(signal: AbortSignal, refresh = false) {
    const revision = this.revision;
    this.check(revision, signal);
    const cached = fresh(this.lists);
    if (!refresh && cached) return cached;
    const result = array(await this.service.call("playlists", {}, signal)).map(cloudList);
    this.check(revision, signal);
    const seen = new Set<string>();
    const data = result.filter(list => {
      if (seen.has(list.id)) return false;
      seen.add(list.id);
      return true;
    });
    this.lists = { at: Date.now(), data };
    return data;
  }

  private async tracks(key: string, signal: AbortSignal, refresh = false) {
    const revision = this.revision;
    this.check(revision, signal);
    listID(key);
    const cached = this.songs?.id === key ? fresh(this.songs) : undefined;
    if (!refresh && cached) return cached;
    const result = row(await this.service.call("playlist", { id: key }, signal));
    this.check(revision, signal);
    if (result.id !== key) throw new ServiceError("unmatched");
    const data = array(result.tracks).map(trackFrom);
    const version = id(result.revision);
    if (version) this.versions.set(data, version);
    this.songs = { id: key, at: Date.now(), data };
    return data;
  }

  private async edit<T>(signal: AbortSignal, apply: (revision: number) => Promise<T>) {
    this.check(this.revision, signal);
    if (this.writing) throw new ServiceError("limit");
    this.writing = true;
    const epoch = this.service.generation();
    this.clear();
    try {
      const value = await apply(this.revision);
      if (epoch !== this.service.generation() || signal.aborted) throw new ServiceError("interrupted");
      return value;
    } finally {
      if (epoch === this.service.generation()) { this.clear(); this.writing = false; }
    }
  }

  private async modify(op: Exclude<Mutation, "createPlaylist">, input: {
    id: string; title?: string; trackId?: string; index?: number; from?: number; to?: number;
  }, signal: AbortSignal) {
    return this.edit(signal, async revision => {
      const key = listID(input.id);
      const list = (await this.listRows(signal, true)).find(item => item.id === key);
      this.check(revision, signal);
      if (!list?.owned || list.fixed) throw new ServiceError("denied");
      let params: Record<string, unknown> = { id: key };
      if (op === "renamePlaylist") params.name = title(input.title ?? "");
      else if (op !== "deletePlaylist") {
        const token = await this.recordings.key(input.trackId ?? "", signal);
        this.check(revision, signal);
        const tracks = await this.tracks(key, signal, true);
        this.check(revision, signal);
        const version = this.versions.get(tracks);
        if (version) params.revision = version;
        const expected = "kugou-open:" + token;
        if (op === "addToPlaylist") {
          if (tracks.some(track => track.id === expected)) return;
          params.trackIds = [token];
        } else {
          const position = index(input.index ?? input.from ?? -1);
          if (tracks[position]?.id !== expected) throw new ServiceError("unmatched");
          if (op === "movePlaylistTrack") {
            const to = index(input.to ?? -1);
            if (!tracks[to]) throw new ServiceError("unmatched");
            if (position === to) return;
            params = { ...params, from: position, to, expected: token };
          } else {
            // Both services remove by recording ID, so ambiguous duplicates
            // cannot safely be addressed as a single occurrence.
            if (tracks.filter(t => t.id === expected).length !== 1) throw new ServiceError("unmatched");
            params.trackIds = [token];
          }
        }
      }
      await this.service.call(op, params, signal);
    });
  }

  private async personal(kind: "recent" | "hearts", offset: number, signal: AbortSignal) {
    const revision = this.revision;
    this.check(revision, signal);
    const cached = offset ? fresh(this[kind]) : undefined;
    if (cached) return page(cached, offset);
    const result = await this.service.call(kind === "recent" ? "recent" : "allLiked", {}, signal);
    this.check(revision, signal);
    const data = array(result).map(trackFrom);
    this[kind] = { at: Date.now(), data };
    return page(data, offset);
  }

  private async toggle(op: "savePlaylist" | "followArtist", input: { id: string; on: boolean }, signal: AbortSignal) {
    if (!id(input.id) || typeof input.on !== "boolean") throw new ServiceError("format");
    await this.edit(signal, async () => { await this.service.call(op, { id: input.id, on: input.on }, signal); });
  }

  readonly actions: SourceActions = {
    playlists: async ({ offset }, signal) => page(await this.listRows(signal, !offset), offset),
    playlist: async ({ id, offset }, signal) => page(await this.tracks(id, signal, !offset), offset),
    createPlaylist: ({ title: raw }, signal) => this.edit(signal, async () => {
      const list = cloudList(await this.service.call("createPlaylist", { name: title(raw) }, signal));
      if (!list.owned || list.fixed) throw new ServiceError("unmatched");
      return list;
    }),
    renamePlaylist: (input, signal) => this.modify("renamePlaylist", input, signal),
    deletePlaylist: (input, signal) => this.modify("deletePlaylist", input, signal),
    addToPlaylist: (input, signal) => this.modify("addToPlaylist", input, signal),
    removeFromPlaylist: (input, signal) => this.modify("removeFromPlaylist", input, signal),
    like: ({ id: key, on }, signal) => this.edit(signal, async revision => {
      if (typeof on !== "boolean") throw new ServiceError("format");
      const token = await this.recordings.key(key, signal);
      this.check(revision, signal);
      await this.service.call("like", { id: token, on }, signal);
    }),
    liked: ({ offset }, signal) => this.personal("hearts", offset, signal),
    recent: ({ offset }, signal) => this.personal("recent", offset, signal),
    // Only the host's explicit "sync play" action reaches this method.
    played: ({ trackId }, signal) => this.edit(signal, async revision => {
      const token = await this.recordings.key(trackId, signal);
      this.check(revision, signal);
      if (!id(token.split("_")[1])) throw new ServiceError("unmatched");
      await this.service.call("played", { id: token }, signal);
    }),
    savePlaylist: (input, signal) => this.toggle("savePlaylist", input, signal),
    followArtist: (input, signal) => this.toggle("followArtist", input, signal),
    movePlaylistTrack: (input, signal) => this.modify("movePlaylistTrack", input, signal),
  };
}
