import { collection, encode, fail, type Connection } from "./connection";
import { application, digest, machine, send } from "./gateway";
import { readTimedText } from "./timing";
import { id, row, text, type Row } from "./transport";

function integer(value: unknown) {
  if (value == null || value === "" || value === "0" || value === 0) return 0;
  return id(value) ?? fail("unmatched");
}
export function edition(raw: unknown) {
  if (typeof raw !== "string") fail("unmatched");
  const match = /^([0-9A-F]{32})_(\d{1,16})_(\d{1,16})$/.exec(raw);
  if (!match) fail("unmatched");
  return { hash: match[1], mix: integer(match[2]), album: integer(match[3]) };
}

export function recording(value: Row) {
  const r = { ...value, ...row(value.base), ...row(value.audio_info) };
  const hash = text(r.hash || r.FileHash || r.audio_hash || r.HASH || r.hash_128 || r.Hash).toUpperCase();
  const mix = integer(r.mixsongid || r.album_audio_id || r.audio_id || r.MixSongID || r.add_mixsongid || r.Audioid);
  const album = row(value.album_info ?? value.albuminfo);
  const group = integer(r.album_id || r.albumid || r.AlbumID || album.album_id);
  if (!/^[\dA-F]{32}$/.test(hash)) fail("unmatched");
  const label = text(r.filename || r.FileName || r.name);
  const split = label.indexOf(" - ");
  const name = text(r.songname || r.SongName || r.song_name || r.audio_name || r.OriSongName) ||
    (split > 0 ? label.slice(split + 3) : label);
  if (!name) fail("format");
  const credits = r.singerinfo || r.singers || r.authors || r.Singers;
  const artists = Array.isArray(credits) ? collection(credits, 64).map(s => ({
    id: id(s.id ?? s.author_id ?? s.singerid ?? s.singer_id),
    name: text(s.name ?? s.author_name ?? s.singername ?? s.singer_name),
  })) : [];
  if (!artists.length) artists.push({ id: id(r.singerid || r.singer_id),
    name: text(r.singername || r.singer_name || r.SingerName || r.author_name) || (split > 0 ? label.slice(0, split) : "") });
  const length = Number(r.timelen || r.duration || r.Duration || r.time_length || r.audio_duration || 0);
  return {
    id: [hash, mix, group].join("_"), name, artists,
    duration: r.timelen || length >= 10000 ? length : length * 1000,
    album: { name: text(r.album_name || r.albumname || r.AlbumName || album.album_name || album.name),
      imageUrl: r.sizable_cover || r.album_sizable_cover || r.cover || r.imgurl || r.album_img || album.sizable_cover || album.cover },
  };
}

export async function stream(job: Connection, input: Row) {
  const { hash, mix, album } = edition(input.id);
  const tier = input.quality;
  if (tier !== "standard" && tier !== "high" && tier !== "lossless") fail("unavailable");
  const file = hash.toLowerCase();
  const token = digest(file + "57ae12eb6890223e355ccfcb74edf70d" + application + machine(job) + (job.session?.uid ?? 0));
  const quality = { lossless: "flac", high: "320", standard: "128" }[tier];
  const data = await send(job, "/v5/url", { mode: "get", route: "trackercdn", params: {
    key: token, hash: file, album_audio_id: mix, album_id: album, quality, cmd: 26, version: 11430,
    clientver: 11430, area_code: 1, behavior: "play", ssa_flag: "is_fromtrack", pid: 2, pidversion: 3001,
    page_id: 151369488, ppage_id: "463467626,350369493,788954147", module: "", IsFreePart: 0,
  } });
  if ((mix && data.album_audio_id && integer(data.album_audio_id) !== mix) ||
    (album && data.album_id && integer(data.album_id) !== album)) fail("unmatched");
  const url = Array.isArray(data.url) ? data.url[0] : data.url;
  if (typeof url !== "string" || !url || data.is_free_part === 1) fail("unavailable");
  const type = text(data.extName || data.ext || url.split("?")[0].split(".").at(-1)).toLowerCase();
  const rate = Number(data.bitRate ?? data.bitrate);
  const bitRate = rate > 10000 ? Math.round(rate / 1000) : rate;
  const actual = type === "flac" ? "lossless" : bitRate >= 300 ? "high" :
    bitRate > 0 && bitRate <= 192 ? "standard" : undefined;
  if (tier !== actual) fail("unavailable");
  return { url, quality: actual, type, bitRate };
}

export async function lyrics(job: Connection, input: Row) {
  const { hash, mix } = edition(input.id);
  const base = "https://lyrics.kugou.com/";
  const search = encode({ hash, album_audio_id: mix || "", client: "mobi", ver: 1, man: "yes", keyword: "", duration: "" });
  const hits = row(await (await job.request(base + "search?" + search)).json());
  const candidate = collection(hits.candidates ?? [], 100).find(item =>
    (!item.hash || text(item.hash).toUpperCase() === hash) &&
    (!mix || !item.album_audio_id || id(item.album_audio_id) === mix));
  if (!candidate || !id(candidate.id) || !text(candidate.accesskey)) fail("unavailable");
  const query = encode({ ver: 1, client: "android", fmt: "krc", charset: "utf8", id: id(candidate.id)!,
    accesskey: text(candidate.accesskey, 512) });
  const response = row(await (await job.request(base + "download?" + query)).json());
  if (response.id && id(response.id) !== id(candidate.id)) fail("unmatched");
  return readTimedText(response.content);
}
