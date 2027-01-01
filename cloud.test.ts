import { expect, test } from "nsh/test";
import { client } from "./client";
import { Service, ServiceError } from "./service";
import { CloudLibrary } from "./library";
import { Recordings } from "./recording";
import { KugouCatalog } from "./catalog";
import { CatalogClient, type Row } from "./transport";

const host = { online: () => true, settingsOpen: () => true, changed() {} };
const signal = () => new AbortController().signal;
const reason = (e: unknown) => e instanceof ServiceError ? e.reason : "error";
const folder = { listid: 12, list_create_userid: 7, type: 0, name: "甲", total_ver: 5 };
const singer = "测试歌手";
const item = (n: number) => ({ hash: String(n).padStart(32, "A"), mixsongid: 91 + n, album_id: 12,
  songname: "歌曲" + n, singername: singer, fileid: n + 1000, sort: n, timelen: 20000 });
function key(n: number) { const r = item(n); return r.hash + "_" + r.mixsongid + "_12"; }
const tracks = [item(1), item(2)];
const page = (version = 8) => ({ songs: tracks, list_ver: version, total: tracks.length });
function setup(server: (path: string, body: Row, url: URL, options: RequestInit) => Row) {
  const calls: string[] = [];
  const service = new Service(host, job => ({
    ...client(job), signIn: () => ({ name: "甲", uid: "7", ticket: "offline", channel: "kugou" }),
  }), async (input, options = {}) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const payload = typeof options.body === "string" && options.body.startsWith("{") ? JSON.parse(options.body) : {};
    const data = server(url.pathname, payload, url, options);
    return new Response(JSON.stringify({ status: 1, data }));
  });
  const catalog = new KugouCatalog(new CatalogClient(() => true, async () => { throw Error("not used"); }));
  const library = new CloudLibrary(service, new Recordings(service, catalog));
  return { service, calls, actions: library.actions };
}
test("an edit rejects a changed revision and never substitutes a recording by hash", async () => {
  let reads = 0;
  const { actions, service, calls } = setup(path => {
    if (path === "/v7/get_all_list") return { list: [folder] };
    if (path === "/v4/get_list_all_file_v3") return page(++reads);
    throw Error("unexpected write");
  });
  await service.startScan("kugou");
  const input = { id: "u12", index: 0, trackId: "kugou-open:" + key(1) };
  expect(await actions.removeFromPlaylist!(input, signal()).catch(reason)).toBe("unmatched");
  expect(await actions.movePlaylistTrack!({ ...input, from: 0, to: 1 }, signal()).catch(reason)).toBe("unmatched");
  expect(reads).toBe(4);
  expect(calls.every(p => p.includes("get_"))).toBe(true);
});
test("liked songs edit the right membership once and preserve server-side file identity", async () => {
  const writes: Row[] = [];
  const { service } = setup((path, body) => {
    if (path === "/v7/get_all_list") return { info: [{ ...folder, listid: 2, is_def: 2 }] };
    if (path === "/v4/get_list_all_file_v3") return page();
    writes.push(body);
    return {};
  });
  await service.startScan("kugou");
  const liked = await service.call("allLiked", {}, signal()) as Row[];
  expect(liked.map(x => x.id)).toEqual([key(1), key(2)]);
  await service.call("like", { id: key(1), on: true }, signal());
  await service.call("like", { id: key(2), on: false }, signal());
  await service.call("like", { id: key(3), on: true }, signal());
  expect(writes.length).toBe(2);
  expect(writes[0].data).toEqual([{ fileid: 1002 }]);
  expect(writes[0].list_ver).toBe(8);
  expect((writes[1].data as Row[])[0].mixsongid).toBe(94);
  expect(await service.call("like", { id: key(1).replace("_92_", "_82_"), on: false }, signal()).catch(reason)).toBe("unmatched");
  expect(writes.length).toBe(2);
});
test("metadata, order, follow and delete use protected request bodies and read back the modified folder", async () => {
  const changed: string[] = [];
  const receipts: string[] = [];
  let current = { ...folder }, exists = false;
  const { service } = setup((path, body, url, options) => {
    if (path === "/v7/get_all_list") return { info: exists ? [current] : [] };
    if (path === "/v4/get_list_all_file_v3") return page();
    changed.push(path);
    if (path === "/cloudlist.service/v5/add_list") { exists = true; return { listid: 12 }; }
    if (path.includes("followservice")) {
      if (body.token || typeof body.params !== "string" || !/^[a-f0-9]+$/.test(body.params)) throw Error("open body");
      receipts.push(String(body.p));
    } else {
      receipts.push(url.searchParams.get("p") ?? "");
      if (path === "/v2/delete_list") {
        if (typeof options.body !== "string" || options.body.startsWith("{")) throw Error("open delete");
        exists = false;
      } else if (!(options.body instanceof Uint8Array) || !options.body.length || options.body.length % 16) {
        throw Error("invalid request");
      }
      if (path === "/v1/modify_list") current.name = "乙";
    }
    return {};
  });
  await service.startScan("kugou");
  await service.call("createPlaylist", { name: "甲" }, signal());
  await service.call("renamePlaylist", { id: "u12", name: "乙" }, signal());
  await service.call("movePlaylistTrack", { id: "u12", from: 0, to: 1, expected: key(1), revision: 8 }, signal());
  await service.call("followArtist", { id: "44", on: true }, signal());
  await service.call("followArtist", { id: "44", on: false }, signal());
  await service.call("deletePlaylist", { id: "u12" }, signal());
  expect(receipts.every(value => /^[0-9a-f]{256}$/i.test(value))).toBe(true);
  expect(new Set(receipts).size).toBe(5);
  expect(changed).toEqual(["/cloudlist.service/v5/add_list", "/v1/modify_list", "/v1/modify_song_sort",
    "/followservice/v3/follow_singer", "/followservice/v3/unfollow_singer", "/v2/delete_list"]);
});
test("recent history deduplicates editions and never uploads from a read", async () => {
  const { service, calls } = setup((path, body) => {
    if (path === "/playhistory/v1/get_songs") return body.bp ?
      { songs: [{ ot: 9, info: item(2) }, { ot: 7, info: item(1) }] } :
      { songs: [{ ot: 3, info: item(1) }], has_more: 1, bp: "next" };
    if ((body.songs as Row[])[0].mxid !== 92) throw Error("wrong track");
    return {};
  });
  await service.startScan("kugou");
  const recent = await service.call("recent", {}, signal()) as Row[];
  expect(recent.map(x => x.id)).toEqual([key(2), key(1)]);
  expect(calls).toEqual(["/playhistory/v1/get_songs", "/playhistory/v1/get_songs"]);
  await service.call("played", { id: key(1) }, signal());
  expect(calls.at(-1)).toBe("/playhistory/v1/upload_songs");
});
test("cross-page changes cannot yield an incomplete or mixed playlist", async () => {
  const { service } = setup((_, body) => ({ songs: [item(Number(body.page))], count: 2, list_ver: body.page }));
  await service.startScan("kugou");
  expect(await service.call("playlist", { id: "u12" }, signal()).catch(reason)).toBe("unmatched");
});

test("saving and removing another person's list uses the matching collection only", async () => {
  let stored = false;
  let writes = 0;
  const shared = { listid: 42, type: 1, list_create_userid: 86, name: "他人歌单", global_collection_id: "86" };
  const { service } = setup((path, body) => {
    if (path === "/v7/get_all_list") return { list: stored ? [folder, shared] : [folder] };
    if (path === "/v3/get_list_info") return { info: [shared] };
    if (path === "/cloudlist.service/v5/add_list") {
      if (body.list_create_gid !== "86" || body.type !== 1) throw Error("wrong collection");
      writes++;
      stored = true;
    } else if (path === "/v2/delete_list") {
      writes++;
      stored = false;
    } else throw Error("unexpected operation");
    return {};
  });
  await service.startScan("kugou");
  for (const on of [true, true, false, false]) await service.call("savePlaylist", { id: "86", on }, signal());
  expect(writes).toBe(2);
});
