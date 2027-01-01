import { account, collection, fail, type Actions, type Connection } from "./connection";
import { editList, follow } from "./envelope";
import { send, time } from "./gateway";
import { edition, recording } from "./media";
import { id, row, text, type Row } from "./transport";

const route = "cloudlist.service";
const maxRows = 10000;
const listSize = 200;
const trackSize = 300;
function number(key: unknown) { return id(key) ?? fail("unmatched"); }
function integer(key: unknown) {
  if (key === undefined || key === 0 || key === "0") return 0;
  return number(key);
}
function group(raw: Row, current: string) {
  const mine = Number(raw.type ?? 0) === 0 && String(raw.list_create_userid || current) === current;
  const list = number(raw.listid), name = text(raw.name);
  const external = text(raw.global_collection_id || raw.list_create_gid, 96);
  const fixed = !mine || list === 2 || [1, 2].includes(Number(raw.is_def));
  if (!name || (!mine && !/^[a-zA-Z0-9_-]+$/.test(external))) fail("format");
  return { id: mine ? "u" + list : external, name, fixed, list, mine, raw, trackCount: integer(raw.count) };
}
type Folder = ReturnType<typeof group>;
type Entry = { file: number; order: number; track: ReturnType<typeof recording> };

class AccountLibrary {
  constructor(private job: Connection) {}
  private get user() { return account(this.job); }
  private get auth() { return { userid: this.user.uid, token: this.user.ticket }; }

  async lists() {
    const found: Folder[] = [];
    const keys = new Set<string>();
    for (let page = 1; found.length < maxRows; page++) {
      const response = await send(this.job, "/v7/get_all_list", {
        route, params: { plat: 1 },
        body: { ...this.auth, page, pagesize: listSize, type: 2, total_ver: 979 },
      });
      const batch = collection(response.info ?? response.list, listSize);
      for (const r of batch) {
        const item = group(r, this.user.uid);
        if (keys.has(item.id)) fail("unmatched");
        keys.add(item.id);
        found.push(item);
      }
      const total = Number(response.total ?? response.count);
      if (Number.isSafeInteger(total) && found.length >= total) return found;
      if (!batch.length && total > found.length) fail("format");
      if (batch.length < listSize && !(total > found.length)) return found;
    }
    return fail("limit");
  }

  private async owned(target: unknown) {
    const matches = (await this.lists()).filter(list => list.id === target);
    if (matches.length !== 1 || matches[0].fixed || !matches[0].mine) fail("denied");
    return matches[0];
  }
  private async liked() {
    const folders = (await this.lists()).filter(f => f.mine && (f.list === 2 || Number(f.raw.is_def) === 2));
    if (folders.length !== 1) fail("unmatched");
    return folders[0];
  }
  private async entries(listid: number) {
    let revision: number | undefined, count: number | undefined;
    const rows: Entry[] = [];
    const files = new Set<number>();
    for (let page = 1; rows.length < maxRows; page++) {
      const payload = await send(this.job, "/v4/get_list_all_file_v3", {
        route, body: { ...this.auth, listid, page, pagesize: trackSize, type: 0, area_code: 1,
          allplatform: 1, show_cover: 1 },
      });
      const version = integer(payload.list_ver);
      if (revision !== undefined && revision !== version) fail("unmatched");
      revision = version;
      const batch = collection(payload.songs ?? payload.info ?? payload.list, trackSize);
      const length = payload.count ?? payload.total;
      if (length != null) {
        if (count !== undefined && count !== integer(length)) fail("unmatched");
        count = integer(length);
        if (count > maxRows) fail("limit");
      }
      for (const item of batch) {
        const file = integer(item.fileid);
        if (file && files.has(file)) fail("unmatched");
        if (file) files.add(file);
        rows.push({ file, order: integer(item.sort), track: recording(item) });
      }
      if (rows.length > maxRows || (count !== undefined && rows.length > count)) fail("limit");
      if (rows.length === count || (count === undefined && batch.length < trackSize)) {
        rows.sort((a, b) => a.order - b.order || b.file - a.file);
        return { rows, revision };
      }
      if (!batch.length) fail("format");
    }
    return fail("limit");
  }
  async open(key: unknown) {
    if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{1,96}$/.test(key)) fail("format");
    if (/^u\d+$/.test(key)) {
      const snapshot = await this.entries(number(key.slice(1)));
      return { id: key, revision: snapshot.revision, tracks: snapshot.rows.map(entry => entry.track) };
    }
    const tracks: ReturnType<typeof recording>[] = [];
    const seen = new Set<string>();
    while (tracks.length < maxRows) {
      const result = await send(this.job, "/pubsongs/v2/get_other_list_file_nofilt", {
        mode: "get", params: { global_collection_id: key, pagesize: trackSize, begin_idx: tracks.length,
          plat: 1, type: 1, mode: 1, personal_switch: 1, area_code: 1 },
      });
      const page = collection(result.songs || result.info || result.list, trackSize).map(recording);
      const fingerprint = page.map(song => song.id).join(",");
      if (seen.has(fingerprint)) fail("format");
      seen.add(fingerprint);
      tracks.push(...page);
      const total = Number(result.count);
      if (tracks.length > maxRows) fail("limit");
      if (tracks.length >= total || (!Number.isFinite(total) && page.length < trackSize)) return { id: key, tracks };
      if (!page.length) fail("format");
    }
    return fail("limit");
  }
  async hearts() {
    const { rows } = await this.entries((await this.liked()).list);
    return rows.map(entry => entry.track);
  }
  private async modify(item: Folder, key: unknown, include: boolean, expected?: unknown) {
    const ref = edition(key);
    const { rows, revision } = await this.entries(item.list);
    if (expected != null && expected !== revision) fail("unmatched");
    const current = rows.filter(entry => entry.track.id === key);
    if (include) {
      if (current.length) return;
      const file = { hash: ref.hash, album_id: ref.album, mixsongid: ref.mix, number: 1,
        name: ref.hash, size: 0, bitrate: 0, timelen: 0, sort: 0 };
      await send(this.job, "/cloudlist.service/v6/add_song", {
        params: { last_area: "gztx", last_time: time() },
        body: { ...this.auth, listid: String(item.list), list_ver: revision, type: 0, slow_upload: 1,
          scene: "false;null", data: [file] },
      });
    } else {
      if (current.length !== 1 || !current[0].file) fail("unmatched");
      await send(this.job, "/v4/delete_songs", { route, body: {
        token: this.user.ticket, userid: number(this.user.uid), listid: item.list, list_ver: revision, type: 0,
        data: [{ fileid: current[0].file }],
      } });
    }
  }
  async change(input: Row, add: boolean) {
    if (!Array.isArray(input.trackIds) || input.trackIds.length !== 1) fail("format");
    return this.modify(await this.owned(input.id), input.trackIds[0], add, input.revision);
  }
  async like(input: Row) {
    if (typeof input.on !== "boolean") fail("format");
    return this.modify(await this.liked(), input.id, input.on);
  }
  async reorder({ id: key, from, to, expected, revision: version }: Row) {
    const item = await this.owned(key);
    const { rows, revision } = await this.entries(item.list);
    if (version != null && version !== revision) fail("unmatched");
    const a = integer(from), b = integer(to);
    if (from == null || to == null || !revision || rows.some(e => !e.file) || !rows[b] || !rows[a] ||
        rows[a].track.id !== expected) fail("unmatched");
    if (a === b) return;
    const selected = rows[a];
    const rest = rows.filter((_, i) => i !== a);
    const order = [...rest.slice(0, b), selected, ...rest.slice(b)];
    await editList(this.job, "/v1/modify_song_sort", { type: 0, listid: item.list, list_ver: revision,
      data: order.map((entry, sort) => ({ sort, fileid: entry.file })) });
  }
  private async add(name: string, gid?: string, source?: Row) {
    const userid = number(this.user.uid);
    return send(this.job, "/cloudlist.service/v5/add_list", {
      params: { last_time: time(), last_area: "gztx" },
      body: { userid, token: this.user.ticket, name, type: gid ? 1 : 0, total_ver: 0, from_shupinmv: 0, source: 1,
        is_pri: 0, list_create_gid: gid || "", list_create_listid: integer(source?.list_create_listid),
        list_create_userid: source ? integer(source.list_create_userid) : userid },
    });
  }
  async create(raw: unknown) {
    const name = text(raw, 80);
    if (!name || name !== raw) fail("format");
    const receipt = await this.add(name);
    const list = number(receipt.listid ?? row(receipt.info).listid);
    const result = await this.owned("u" + list);
    if (result.name !== name) fail("unmatched");
    return result;
  }
  async rename({ id: key, name }: Row) {
    const item = await this.owned(key);
    if (!text(name, 80) || text(name, 80) !== name) fail("format");
    const old = item.raw;
    await editList(this.job, "/v1/modify_list", { listid: item.list, total_ver: integer(old.total_ver),
      sort: integer(old.sort), tags: old.tags ?? "", intro: old.intro ?? "", type: 0, name });
    if ((await this.owned(key)).name !== name) fail("unmatched");
  }
  private async remove(entry: Folder) {
    await editList(this.job, "/v2/delete_list", { listid: entry.list, total_ver: integer(entry.raw.total_ver),
      type: entry.mine ? 0 : 1 });
    if ((await this.lists()).some(list => list.list === entry.list)) fail("unmatched");
  }
  async delete(key: unknown) { return this.remove(await this.owned(key)); }
  async collect(input: Row) {
    const key = String(number(input.id));
    if (typeof input.on !== "boolean") fail("format");
    const existing = (await this.lists()).find(item => !item.mine && item.id === key);
    if (!input.on) return existing && this.remove(existing);
    if (existing) return;
    const data = await send(this.job, "/v3/get_list_info", { route: "pubsongs",
      body: { ...this.auth, data: [{ global_collection_id: key }] } });
    const [info] = collection(data.info ?? data.list, 1);
    if (!info || String(info.global_collection_id ?? key) !== key) fail("unmatched");
    const title = text(info.specialname || info.name);
    if (!title) fail("unmatched");
    await this.add(title, key, info);
    if (!(await this.lists()).some(e => !e.mine && e.id === key)) fail("unmatched");
  }
  async recent() {
    const history = new Map<string, { at: number; song: ReturnType<typeof recording> }>();
    let cursor = "";
    for (let n = 0; n < 8; n++) {
      const result = await send(this.job, "/playhistory/v1/get_songs", { body: {
        token: this.user.ticket, userid: number(this.user.uid), source_classify: "app", to_subdivide_sr: 1,
        ...(cursor && { bp: cursor }),
      } });
      for (const item of collection(result.songs ?? result.list ?? result.info)) {
        const song = recording(row(item.info || item));
        const at = Number(item.ot);
        if (!Number.isFinite(at)) continue;
        const saved = history.get(song.id);
        if (!saved || at > saved.at) history.set(song.id, { song, at });
      }
      const next = text(result.bp, 512);
      if (!Number(result.has_more) || !next || next === cursor) break;
      cursor = next;
    }
    return Array.from(history.values()).sort((a, b) => b.at - a.at).map(h => h.song);
  }
  async played(key: unknown) {
    const { mix } = edition(key);
    if (!mix) fail("unmatched");
    await send(this.job, "/playhistory/v1/upload_songs", { params: { plat: 3 }, body: {
      userid: number(this.user.uid), token: this.user.ticket, songs: [{ op: 1, mxid: mix, pc: 1, ot: time() }],
    } });
  }
}

export function cloud(job: Connection) {
  const library = new AccountLibrary(job);
  return {
    playlists: () => library.lists(), playlist: p => library.open(p.id),
    allLiked: () => library.hearts(), like: p => library.like(p),
    recent: () => library.recent(), played: p => library.played(p.id),
    createPlaylist: p => library.create(p.name), renamePlaylist: p => library.rename(p), deletePlaylist: p => library.delete(p.id),
    addToPlaylist: p => library.change(p, true), removeFromPlaylist: p => library.change(p, false),
    movePlaylistTrack: p => library.reorder(p), savePlaylist: p => library.collect(p), followArtist: p => follow(job, p),
  } satisfies Partial<Actions>;
}
