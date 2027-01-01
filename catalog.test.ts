import { expect, test } from "nsh/test";
import { matchingLabels, suggestionText } from "./suggestions";
import { categories, KugouCatalog } from "./catalog";
import { CatalogClient, CatalogError, chartID } from "./transport";
import type { CollectionRef } from "./source";

const signal = () => new AbortController().signal;
const album: CollectionRef = { kind: "album", id: 141, title: "拾光", subtitle: "示例", count: 2 };
const hash = "AB01".repeat(8);
const art = "http://imge.kugou.com/stdmusic/{size}/20260101/a.jpg?track=secret";
const item = {
  audio_id: 17, album_audio_id: 101, album_id: "141", filename: "林甲 - 光 - 序曲", duration: 188,
  trans_param: { union_cover: art }, hash, token: "sensitive", url: "https://invalid.example/secret",
};
const special = { specialid: 456, specialname: "静夜", nickname: "编辑", songcount: 81, imgurl: art };
const succeeded = (data: unknown) => ({ status: 1, errcode: 0, data });
const payload = (info: unknown[]) => succeeded({ info, total: info.length });
function setup(reply: (url: URL) => unknown) {
  const calls: URL[] = [];
  const client = new CatalogClient(() => true, async url => {
    const address = new URL(url);
    calls.push(address);
    return new Response(JSON.stringify(reply(address)), { headers: { "content-type": "text/html" } });
  });
  return { catalog: new KugouCatalog(client), calls };
}
async function fails(job: Promise<unknown>) {
  const error = await job.then(() => null, reason => reason);
  expect(error instanceof CatalogError).toBe(true);
}

test("rank ids stay separate from playlists even if the source reuses a number", async () => {
  const { catalog, calls } = setup(url => {
    if (url.pathname.endsWith("/rank/list")) return payload([{ rankname: "榜单", rankid: 456 }, { rankid: -1 }]);
    if (url.pathname === "/plist/index") return { plist: { list: { info: [special, special] } } };
    return payload([item]);
  });
  const charts = await catalog.charts(signal());
  const picks = await catalog.recommendations(20, undefined, signal());
  expect(charts.length).toBe(1);
  expect(charts[0].id).toBe(chartID(456));
  expect(picks.length).toBe(1);
  expect(picks[0].id).toBe(456);
  await catalog.songs(charts[0], signal());
  await catalog.songs(picks[0], signal());
  expect(calls[2].pathname).toBe("/api/v3/rank/song");
  expect(calls[2].searchParams.get("rankid")).toBe("456");
  expect(calls[3].pathname).toBe("/api/v3/special/song");
  expect(calls[3].searchParams.get("specialid")).toBe("456");
});

test("album edition IDs, titles with dashes and credits survive projection, tokens and hashes stay out", async () => {
  const { catalog } = setup(() => payload([
    item, { ...item, album_audio_id: 102, singername: "乙", songname: "原版" }, item,
    { ...item, album_audio_id: undefined }, { ...item, album_audio_id: -2 },
  ]));
  const values = await catalog.songs(album, signal());
  expect(values.map(song => song.id)).toEqual(["kugou:101","kugou:102"]);
  expect(values[0].artist).toBe("林甲");
  expect(values[0].title).toBe("光 - 序曲");
  expect(values[0].album).toBe(album.title);
  expect(values[0].duration).toBe(188);
  expect(values[0].artwork).toBe("https://imgessl.kugou.com/stdmusic/400/20260101/a.jpg");
  expect(values[1].artist).toBe("乙");
  expect(/sensitive|secret|AB01|hash|token|http:/.test(JSON.stringify(values))).toBe(false);
});

test("request only an album id when resolving a song link and verify the exact release", async () => {
  const { catalog, calls } = setup(() => payload([
    { ...item, album_id: "142", album_audio_id: 78 },
    { ...item, hash: "09".repeat(16), album_audio_id: 100 }, item,
  ]));
  const link = await catalog.resolveShare("分享 https://www.kugou.com/song/#hash=" + hash + "&album_id=141。", signal());
  expect(link).toEqual({ kind: "song", id: 101 });
  expect(calls.length).toBe(1);
  expect(calls[0].host).toBe("mobiles.kugou.com");
  expect(calls[0].searchParams.get("albumid")).toBe("141");
  expect(calls[0].href.includes(hash)).toBe(false);
  expect((await catalog.song(101, signal())).title).toBe("光 - 序曲");
  expect(catalog.url("song",101)).toBe("https://www.kugou.com/song/#hash=" + hash + "&album_id=141");
  catalog.clear();
  expect(catalog.url("song",101)).toBe(undefined);
  await fails(catalog.song(101, signal()));
});

test("ambiguous song links and foreign collections never select another release", async () => {
  const { catalog, calls } = setup(() => payload([item, { ...item, album_audio_id: 14 }]));
  const prefix = "https://www.kugou.com/song/#hash=" + hash + "&album_id=141";
  await fails(catalog.resolveShare(prefix, signal()));
  await fails(catalog.resolveShare(prefix + "&album_id=142", signal()));
  await fails(catalog.songs({ ...album, source: "qqmusic" }, signal()));
  expect(await catalog.resolveShare("https://invalid.example/?url=" + prefix, signal())).toBe(undefined);
  expect(calls.length).toBe(1);
});

test("public playlist, album, artist and chart URLs round-trip without network I/O", async () => {
  const { catalog, calls } = setup(() => ({}));
  for (const kind of ["playlist","album","artist"] as const) {
    const link = catalog.url(kind, 987);
    expect(await catalog.resolveShare(link!, signal())).toEqual({ kind, id: 987 });
  }
  const rank = chartID(8888)!;
  expect(await catalog.resolveShare(catalog.url("playlist",rank)!, signal())).toEqual({ kind: "playlist", id: rank });
  expect(calls.length).toBe(0);
});

test("a nonaligned search offset spans two pages and keeps query data encoded", async () => {
  const { catalog, calls } = setup(url => {
    const page = Number(url.searchParams.get("page"));
    return succeeded({ info: [1,2,3].map(n => ({ ...item, album_audio_id: (page - 1) * 3 + n })), total: 6 });
  });
  const { rows: found } = await catalog.searchSongs(" 国风 & 日出 ", 2, 3, signal());
  expect(found.map(song => song.id)).toEqual(["kugou:3","kugou:4","kugou:5"]);
  expect(calls.map(url => url.searchParams.get("page"))).toEqual(["1","2"]);
  expect(calls[0].searchParams.get("keyword")).toBe("国风 & 日出");
  expect((await catalog.searchSongs("", 0, 3, signal())).rows.length).toBe(0);
  expect(calls.length).toBe(2);
});

test("unpaged singer suggestions and album and playlist rows use distinct shapes", async () => {
  const { catalog } = setup(url => {
    if (url.pathname.endsWith("/singer")) return succeeded([{ singername: "甲", singerid: 42 }, { singername: "乙", singerid: 43 }]);
    if (url.pathname.endsWith("/album")) return payload([{ albumname: "春声", albumid: "88", singername: "丙" }]);
    return payload([special]);
  });
  expect((await catalog.searchCollections("云","artist",1,1,signal())).rows[0].id).toBe(43);
  expect((await catalog.searchCollections("云","album",0,30,signal())).rows[0].subtitle).toBe("丙");
  expect((await catalog.searchCollections("云","playlist",0,30,signal())).rows[0].count).toBe(81);
});

test("an optional header enriches shared playlists without replacing real rows on failure", async () => {
  let header: CollectionRef | undefined;
  const list: CollectionRef = { kind: "playlist", id: 456, title: "", subtitle: "", count: 0 };
  for (const response of [succeeded(special), { status: 0, error: "sensitive" }]) {
    const { catalog } = setup(url => url.pathname.endsWith("/info") ? response : succeeded({ info: [item], total: 81 }));
    const songs = await catalog.songs(list, signal(), value => { header = value; });
    expect(songs.length).toBe(1);
    expect(header?.count).toBe(81);
    expect(header?.title).toBe(response.status === 1 ? special.specialname : "");
  }
  const { catalog } = setup(url => url.pathname.endsWith("/info") ? succeeded({ ...special, specialid: 999 }) : payload([item]));
  await fails(catalog.songs(list, signal(), () => {}));
});

test("drop foreign or malformed artwork and avoid durable media credentials", async () => {
  for (const image of ["https://evil.invalid/a.jpg", "http://imge.kugou.com/stdmusic/../a.jpg",
    "https://imge.kugou.com:8443/soft/collection/a.jpg", "https://imgessl.kugou.com/stdmusic/a.mp3"]) {
    const { catalog } = setup(() => payload([{ ...item, trans_param: { union_cover: image } }]));
    const { rows: found } = await catalog.searchSongs("曲",0,5,signal());
    expect(found[0].artwork).toBe(undefined);
  }
});

test("recent share metadata is bounded and eviction never redirects to a newer song", async () => {
  let number = 0;
  const { catalog } = setup(() => payload(Array.from({ length: 100 }, () => ({ ...item, album_audio_id: ++number }))));
  for (let i = 0; i < 6; i++) await catalog.searchSongs("曲",i*100,100,signal());
  expect(catalog.url("song", 1)).toBe(undefined);
  expect(catalog.url("song", 600)?.startsWith("https://www.kugou.com/song/")).toBe(true);
});

test("duplicate rows keep the first visible edition and cannot replace its official link", async () => {
  const { catalog } = setup(() => payload([item, { ...item, hash: "01".repeat(16), album_id: 218, songname: "别的版本" }]));
  const { rows: found } = await catalog.searchSongs("光", 0, 10, signal());
  expect(found.length).toBe(1);
  expect(catalog.url("song",101)).toBe("https://www.kugou.com/song/#hash=" + hash + "&album_id=141");
  found[0].albumID = 999;
  expect((await catalog.song(101, signal())).albumID).toBe(141);
});

test("a switch in a details callback clears all metadata and rejects stale results", async () => {
  const client = new CatalogClient(() => true, async () => new Response(JSON.stringify(payload([item]))));
  const catalog = new KugouCatalog(client);
  await fails(catalog.songs(album, signal(), () => { client.cancelAll(); catalog.clear(); }));
  expect(catalog.url("song",101)).toBe(undefined);
});

test("typing uses only matching labels on the first page and does not populate the song link cache", async () => {
  const { catalog, calls } = setup(() => payload([
    { ...item, filename: "甲 - 听见春天" },
    { ...item, filename: "", singername: "春", songname: "无关标题", album_name: "春色" },
    { ...item, songname: "<em>春</em>色", singername: "乙" },
    { ...item, songname: "https://invalid.example/春" },
  ]));
  expect(await catalog.suggest(" 春 ", signal())).toEqual(["春", "春色", "听见春天"]);
  expect(calls.length).toBe(1);
  expect(calls[0].pathname).toBe("/api/v3/search/song");
  expect(calls[0].searchParams.get("page")).toBe("1");
  expect(calls[0].searchParams.get("pagesize")).toBe("8");
  expect(calls[0].searchParams.get("keyword")).toBe("春");
  expect(catalog.url("song", 101)).toBeUndefined();
  expect(await catalog.suggest("甲 春", signal())).toEqual(["听见春天 甲"]);
  for (const query of ["", "  ", "分享 https://www.kugou.com/song/", "长".repeat(129)]) {
    expect(await catalog.suggest(query, signal())).toEqual([]);
  }
  const stop = new AbortController();
  stop.abort();
  await expect(catalog.suggest("春", stop.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(calls.length).toBe(2);
});

test("cursors advance past invalid or duplicate editions and stop at the server total", async () => {
  const { catalog, calls } = setup(url => {
    const page = Number(url.searchParams.get("page"));
    return succeeded({ total: 4, info: page === 1 ? [item, {}, item] : [{ ...item, album_audio_id: 104 }] });
  });
  const first = await catalog.searchSongs("光", 0, 3, signal());
  expect(first.rows.map(song => song.id)).toEqual(["kugou:101"]);
  expect(first.nextOffset).toBe(3);
  expect(first.more).toBe(true);
  const second = await catalog.searchSongs("光", first.nextOffset!, 3, signal());
  expect(second.rows.map(song => song.id)).toEqual(["kugou:104"]);
  expect(second.nextOffset).toBe(4);
  expect(second.more).toBe(false);
  expect(calls.map(url => url.searchParams.get("page"))).toEqual(["1", "2"]);
});

test("a capped remote page, an unpaged artist array and a failed page boundary keep usable cursors", async () => {
  const { catalog } = setup(url => {
    if (url.pathname.endsWith("/singer")) return succeeded([
      { singerid: 17, singername: "甲" }, {}, { singerid: 19, singername: "乙" },
    ]);
    const page = Number(url.searchParams.get("page"));
    if (url.pathname.endsWith("/song")) {
      if (page === 2) return { status: 0, error: "PRIVATE" };
      return succeeded({ total: 6, info: [item, item, { ...item, album_audio_id: 103 }] });
    }
    return succeeded({ total: 4, info: [1, 2].map(n => ({ ...special, specialid: (page - 1) * 2 + n })) });
  });
  const first = await catalog.searchCollections("云", "artist", 0, 2, signal());
  expect(first).toMatchObject({ nextOffset: 2, more: true });
  expect(first.rows.map(item => item.id)).toEqual([17]);
  const last = await catalog.searchCollections("云", "artist", 2, 2, signal());
  expect(last).toMatchObject({ nextOffset: 3, more: false });
  expect(last.rows.map(item => item.id)).toEqual([19]);
  const short = await catalog.searchCollections("云", "playlist", 0, 30, signal());
  expect(short).toMatchObject({ nextOffset: 2, more: true });
  const final = await catalog.searchCollections("云", "playlist", 2, 30, signal());
  expect(final.rows.map(item => item.id)).toEqual([3, 4]);
  expect(final).toMatchObject({ nextOffset: 4, more: false });
  const partial = await catalog.searchSongs("光", 2, 3, signal());
  expect(partial.rows.map(row => row.id)).toEqual(["kugou:103"]);
  expect(partial).toMatchObject({ nextOffset: 3, more: true });
});

test("completions deduplicate width and case variants, bound output and reject non-search text", () => {
  const labels = ["x-ray", "Ｘ", "X", "x", "demo x", "unrelated", "x 2", "x 3", "x 4", "x 5", "x 6"];
  expect(matchingLabels("x", labels.map(label => [label]))).toEqual(["Ｘ", "x-ray", "x 2", "x 3", "x 4", "x 5"]);
  expect(matchingLabels("x", [["x"], ["X"]])).toEqual(["x"]);
  for (const value of ["//test.invalid", "https：／／test.invalid/path", "data:text/plain,secret",
    "file:/private", "mailto:example", "abc\u202eprivate", "<tag>"]) {
    expect(suggestionText(value)).toBe("");
  }
});

test("large albums keep early share links and use the raw cursor through hidden tracks", async () => {
  const { catalog, calls } = setup(url => {
    const page = Number(url.searchParams.get("page"));
    const info = Array.from({ length: page === 7 ? 3 : 100 }, (_, i) => ({
      ...item, album_audio_id: 1 + (page - 1) * 100 + i,
    }));
    if (page === 2) info[0].album_audio_id = 100;
    if (page === 3) info[0].album_audio_id = 0;
    return succeeded({ info, total: 603, albumid: 141 });
  });
  const rows = await catalog.songs(album, signal());
  expect(rows.length).toBe(601);
  expect(rows[600].id).toBe("kugou:603");
  expect(calls.map(url => url.searchParams.get("page"))).toEqual(["1","2","3","4","5","6","7"]);
  expect(catalog.url("song", 1)?.includes(hash)).toBe(true);
  catalog.clear();
  expect(catalog.url("song", 1)).toBeUndefined();
});

test("later pages cannot splice in another album or repeat indefinitely", async () => {
  const info = Array.from({ length: 100 }, (_, i) => ({ ...item, album_audio_id: 1 + i }));
  const repeated = setup(() => succeeded({ info, total: 800 }));
  expect((await repeated.catalog.songs(album, signal())).length).toBe(100);
  expect(repeated.calls.length).toBe(2);
  const wrong = setup(url => succeeded({ info, total: 200, albumid: url.searchParams.get("page") === "1" ? 141 : 299 }));
  await fails(wrong.catalog.songs(album, signal()));
});

test("a song share is unique across the full album including later discs", async () => {
  const prefix = "https://www.kugou.com/song/#hash=" + hash + "&album_id=141";
  for (const ambiguous of [true, false]) {
    const { catalog, calls } = setup(url => {
      const info = url.searchParams.get("page") === "2" ? [item] : Array.from({ length: 100 }, (_, i) =>
        ({ ...item, album_audio_id: i + 1, hash: ambiguous && i === 58 ? hash : "07".repeat(16) }));
      return succeeded({ info, total: 101 });
    });
    if (ambiguous) await fails(catalog.resolveShare(prefix, signal()));
    else expect(await catalog.resolveShare(prefix, signal())).toEqual({ kind: "song", id: 101 });
    expect(calls.length).toBe(2);
    expect(calls.some(url => url.href.includes(hash))).toBe(false);
  }
});

test("genre selections are explicit and chart groups reuse a single feed", async () => {
  const { catalog, calls } = setup(url => url.pathname.endsWith("/rank/list") ? payload([
    { rankid: 1, rankname: "新歌榜" }, { rankid: 2, rankname: "欧美榜" },
    { rankid: 3, rankname: "民谣榜" }, { rankid: 4, rankname: "城市榜" },
  ]) : payload([special, special]));
  expect((await catalog.chartHome(signal())).map(section => section.title))
    .toEqual(["新歌与热门", "地区榜", "风格榜", "酷狗榜单"]);
  expect(categories.includes("国风")).toBe(true);
  expect((await catalog.recommendations(4, "国风", signal())).length).toBe(1);
  expect(calls[1].searchParams.get("keyword")).toBe("国风");
  await fails(catalog.recommendations(4, "unknown", signal()));
  expect(calls.length).toBe(2);
});

test("cover lookup requests only the exact album and rejects mismatched or unsafe images", async () => {
  const { catalog, calls } = setup(() => succeeded({ albumid: 141, imgurl: art }));
  const track = { id: "kugou:12", title: "曲", album: "专辑", artist: "甲", duration: 20, albumID: 141 };
  expect(await catalog.coverFor({ ...track, id: "qqmusic:12" }, signal())).toBeUndefined();
  expect(await catalog.coverFor({ ...track, albumID: 142 }, signal())).toBeUndefined();
  const url = await catalog.coverFor(track, signal());
  expect(url).toBe("https://imgessl.kugou.com/stdmusic/400/20260101/a.jpg");
  expect(calls.length).toBe(2);
  expect(calls[1].searchParams.get("albumid")).toBe("141");
  expect(await catalog.coverFor({ ...track, artwork: "https://invalid.example/private" }, signal())).toBeUndefined();
});

test("podcasts select spoken albums only, paginate episodes and keep exact official links", async () => {
  const { catalog, calls } = setup(url => {
    if (url.pathname.endsWith("search/album")) return payload([
      { albumid: "141", albumname: "节目", singername: "甲", category: 2 },
      { albumid: 142, albumname: "普通音乐", category: 1 },
      { albumid: 141, albumname: "重名", category: "2" },
    ]);
    expect(url.searchParams.get("albumid")).toBe("141");
    const page = Number(url.searchParams.get("page"));
    const items = Array.from({ length: page === 1 ? 30 : 1 }, (_, i) =>
      ({ ...item, album_audio_id: (page - 1) * 30 + i + 1, album_id: i === 9 ? "142" : "141" }));
    return succeeded({ info: items, total: 31 });
  });
  await fails(catalog.show("album-141", 0, signal()));
  const shows = await catalog.shows(undefined, 0, signal());
  expect(shows.rows).toEqual([{ id: "album-141", title: "节目", subtitle: "甲" }]);
  expect(calls[0].searchParams.get("keyword")).toBe("播客");
  await fails(catalog.show("album-142", 0, signal()));
  const first = await catalog.show(shows.rows[0].id, 0, signal());
  expect(first.rows.length).toBe(29);
  expect(first).toMatchObject({ more: true, nextOffset: 30 });
  expect(first.rows[0]).toMatchObject({ album: "节目", albumID: 141 });
  const next = await catalog.show(shows.rows[0].id, first.nextOffset!, signal());
  expect(next.more).toBe(false);
  expect(next.rows[0].id).toBe("kugou:31");
  expect(catalog.url("song", 31)).toBe("https://www.kugou.com/song/#hash=" + hash + "&album_id=141");
  catalog.clear();
  await fails(catalog.show("album-141", 0, signal()));
  expect(calls.length).toBe(3);
});

test("missing totals never hide a later album page or select a duplicate share", async () => {
  const { catalog, calls } = setup(url => succeeded({
    info: url.searchParams.get("page") === "2" ? [item] :
      Array.from({ length: 100 }, (_, i) => ({ ...item, album_audio_id: i + 1, hash: i ? "09".repeat(16) : hash })),
  }));
  const result = await catalog.songs(album, signal());
  expect(result[100]?.id).toBe("kugou:101");
  await fails(catalog.resolveShare("https://www.kugou.com/song/#hash=" + hash + "&album_id=141", signal()));
  expect(calls.length).toBe(4);
});
