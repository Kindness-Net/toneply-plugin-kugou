import { expect, test } from "nsh/test";
import { KugouCatalog as Catalog } from "./catalog";
import { Recordings, trackFrom, streamFrom, timedDocument } from "./recording";
import { Service, ServiceError } from "./service";
import { CatalogClient } from "./transport";

const code = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA_77_141";
const origin = "https://webfs.yun.kugou.com";
const source = "kugou";
const track = trackFrom({
  id: code, name: "测试音频", artists: [{ name: "甲" }, { name: "乙" }], duration: 128500,
  album: { id: "141", name: "测试集", imageUrl: "https://example.com/private?x=1" },
  url: origin + "/unused", request: "private",
});
const environment = { online: () => true, settingsOpen: () => true, changed() {} };
const signal = () => new AbortController().signal;
const fail = (err: unknown) => err instanceof ServiceError ? err.reason : "other";
const unused = async () => { throw Error("unexpected request"); };
const unusedCatalog = () => new Catalog(new CatalogClient(() => true, unused));

test("portable recording IDs contain no account, artwork query or playback URL", async () => {
  expect(track.id).toBe(source + "-open:" + code);
  expect(track.duration).toBe(128.5);
  expect(track.artist).toBe("甲 / 乙");
  expect(JSON.stringify(track).includes("private")).toBe(false);
  expect(JSON.stringify(track).includes(origin)).toBe(false);
  const r = new Recordings(new Service(environment, undefined, unused), unusedCatalog());
  expect(await r.key(track, signal())).toBe(code);
  for (const key of ["foreign-open:" + code, source + "-open:foo", track.id + "?url=bad", "local:77"]) {
    expect(await r.key(key, signal()).catch(fail)).toBe("unmatched");
  }
});

test("a saved public edition can recover its exact reference with no title matching", async () => {
  let mismatch = false, calls = 0;
  const catalog = new Catalog(new CatalogClient(() => true, async url => {
    calls++;
    const number = mismatch ? 78 : 77;
    expect(new URL(url).searchParams.get("albumid")).toBe("141");
    return new Response(JSON.stringify({ status: 1, errcode: 0, data: {
      albumid: 141, info: [{ album_audio_id: number, album_id: 141, hash: code.split("_")[0] }],
    } }));
  }));
  const recording = new Recordings(new Service(environment, undefined, unused), catalog);
  const saved = { ...track, id: source + ":77", albumID: 141 };
  expect(await recording.key(saved, signal())).toBe(code);
  expect(await recording.key(saved, signal())).toBe(code);
  expect(calls).toBe(1);
  catalog.clear();
  mismatch = true;
  expect(await recording.key(saved, signal()).then(() => "wrong version", () => "blocked")).toBe("blocked");
  expect(calls).toBe(2);
});

test("the player receives only the selected quality from an HTTPS provider CDN", async () => {
  const actual = { url: origin.replace("https:", "http:") + "/audio.ogg", quality: "high", type: "ogg", bitRate: 320 };
  expect(streamFrom(actual, "high")).toEqual({ url: origin + "/audio.ogg", format: "ogg", quality: "high", bitrate: 320000 });
  expect(() => streamFrom(actual, "lossless")).toThrow();
  expect(() => streamFrom({ ...actual, quality: "lossless" }, "lossless")).toThrow();
  for (const url of ["file:///tmp", "https://unrelated.example/path", origin + ".invalid/a", origin + ":9443/a",
    origin.replace("//", "//person@") + "/a", origin + "/a#fragment"]) {
    expect(() => streamFrom({ ...actual, url }, "high")).toThrow();
  }
  const sent: unknown[] = [];
  const service = new Service(environment, () => ({
    signIn(channel) { return { channel, uid: "123", ticket: "fixture", name: "测试" }; },
    stream(input: unknown) { sent.push(input); return { url: origin + "/audio.flac", type: "flac", quality: "lossless" }; }
  }), unused);
  const recordings = new Recordings(service, unusedCatalog());
  await service.startScan("kugou");
  expect((await recordings.resolve(track, signal(), "lossless")).format).toBe("flac");
  expect(await recordings.resolve(track, signal(), "standard").catch(fail)).toBe("unavailable");
  expect(await recordings.resolve(track, signal(), "bogus").catch(fail)).toBe("unavailable");
  expect(sent).toEqual([{ id: code, quality: "lossless" }, { id: code, quality: "standard" }]);
});

test("the platform API requests one rendition and respects a refusal", async () => {
  const calls: string[] = [];
  let denied = false;
  const service = new Service(environment, undefined, async (url, options) => {
    const address = new URL(String(url));
    calls.push(address.pathname + ":" + address.searchParams.get("quality"));
    return new Response(JSON.stringify({ status: 1, data: { url: denied ? [] : [origin + "/mock.mp3"], bitRate: 128 } }));
  });
  const recordings = new Recordings(service, unusedCatalog());
  const stream = await recordings.resolve(track, signal(), "standard");
  expect(stream.url).toBe(origin + "/mock.mp3");
  expect(stream.quality).toBe("standard");
  denied = true;
  expect(await recordings.resolve(track, signal(), "lossless").catch(fail)).toBe("unavailable");
  expect(calls).toEqual(["/v5/url:128", "/v5/url:flac"]);
});

test("word timing, gaps, translations and ordinary LRC stay in track seconds", () => {
  const doc = timedDocument({ lines: [
    { start: 1230, end: 2310, text: "a b", translation: "甲乙", words: [
      { start: 1230, end: 1570, text: "a " }, { start: 1650, end: 2310, text: "b" },
    ] },
    { start: 2800, end: 3200, text: "c", words: [{ start: 5000, end: 5500, text: "c" }] },
  ] })!;
  expect(doc.index(1.22)).toBe(-1);
  expect(doc.index(1.23)).toBe(0);
  expect(doc.nextBoundary(1.4)).toBe(1.57);
  expect(doc.lines[0].translation).toBe("甲乙");
  expect(doc.index(2.31)).toBe(-1);
  expect(doc.lines[1].words).toEqual([]);
  expect(timedDocument({ lrc: "[00:01.00]a", translation: "[00:01.00]甲" })?.lines[0].translation).toBe("甲");
  expect(timedDocument({ lines: [{ start: -1, end: 1, text: "invalid" }] })).toBeUndefined();
});

test("high bitrate and lossless resolve only when both the edition and returned format match", async () => {
  const calls: string[] = [];
  let variant = false;
  const service = new Service(environment, undefined, async url => {
    const args = new URL(String(url)).searchParams;
    if (args.get("album_audio_id") !== "77" || args.get("album_id") !== "141") throw Error("wrong edition");
    const tier = args.get("quality")!;
    calls.push(tier);
    const ext = tier === "flac" && !variant ? "flac" : "mp3";
    return new Response(JSON.stringify({ status: 1, data: { url: [origin + "/test." + ext],
      bitRate: 320000, album_audio_id: tier === "320" && variant ? 88 : 77, album_id: 141 } }));
  });
  const api = new Recordings(service, unusedCatalog());
  expect((await api.resolve(track, signal(), "high")).bitrate).toBe(320000);
  expect((await api.resolve(track, signal(), "lossless")).format).toBe("flac");
  variant = true;
  expect(await api.resolve(track, signal(), "high").catch(fail)).toBe("unmatched");
  expect(await api.resolve(track, signal(), "lossless").catch(fail)).toBe("unavailable");
  expect(calls).toEqual(["320", "flac", "320", "flac"]);
});

test("KRC text consumes relative word offsets and matches the selected album audio ID", async () => {
  const request: string[] = [];
  let wrong = false;
  const service = new Service(environment, undefined, async input => {
    const url = new URL(String(input));
    request.push(url.pathname);
    const annotation = btoa(JSON.stringify({ content: [{ type: 1, lyricContent: [["test"]] }] }));
    const content = "[language:" + annotation + "]\n[2500,700]<0,225,0>a<300,400,0>b";
    const result = url.pathname === "/search" ? { candidates: [
      { id: 99, album_audio_id: 17, accesskey: "bad" },
      { id: 67, album_audio_id: wrong ? 17 : 77, accesskey: "local" },
    ] } : { id: Number(url.searchParams.get("id")), content: btoa(content) };
    return new Response(JSON.stringify(result));
  });
  const api = new Recordings(service, unusedCatalog());
  const lyric = await api.lyrics(track, signal());
  expect(lyric?.lines[0].translation).toBe("test");
  expect(lyric?.lines[0].words[1]).toEqual({ start: 2.8, end: 3.2, text: "b" });
  wrong = true;
  expect(await api.lyrics(track, signal()).catch(fail)).toBe("unavailable");
  expect(request).toEqual(["/search", "/download", "/search"]);
});
