import { client } from "./client";
import { expect, test } from "nsh/test";
import { daily, radio } from "./radio";
import { Service, ServiceError } from "./service";

const env = { online: () => true, settingsOpen: () => true, changed() {} };
const signal = () => new AbortController().signal;
const reason = (err: unknown) => err instanceof ServiceError ? err.reason : "unexpected";
const personal = "normal";

test("the plugin lists stations offline and rejects unrelated station IDs", async () => {
  let calls = 0;
  const service = new Service(env, undefined, async () => { calls++; throw Error("offline"); });
  const api = radio(service);
  const data = await api.stations!({ offset: 0 }, signal());
  expect(data.rows.map(item => item.id)).toEqual([personal, "small"]);
  expect(await api.stationNext!({ id: "__proto__" }, signal()).catch(reason)).toBe("unavailable");
  expect(await daily(service, signal()).catch(reason)).toBe("signIn");
  expect(calls).toBe(0);
});

test("daily and FM only pull the requested shelf with source-specific recording IDs", async () => {
  const calls: string[] = [];
  const tracks = Array.from({ length: 101 }, (_, i) => ({
    name: "记录 " + i, id: "D".repeat(32) + "_" + (i + 1) + "_1", duration: 32000,
  }));
  const service = new Service(env, () => ({
    signIn(channel) { return { channel, uid: "123", ticket: "fixture", name: "测试" }; },
    daily() { calls.push("daily"); return [...tracks, tracks[0]]; },
    stationNext({ id }) { calls.push(String(id)); return [tracks[9], tracks[9], tracks[1]]; }
  }), async () => { throw Error("unexpected network"); });
  await service.startScan("kugou");
  expect(calls).toEqual([]);
  const home = await daily(service, signal());
  expect(home.sections.map(s => s.tracks!.length)).toEqual([100, 1]);
  const api = radio(service);
  const fm = await api.fm!({}, signal());
  expect(fm.map(t => t.id)).toEqual([9, 1].map(i => "kugou-open:" + tracks[i].id));
  await api.stationNext!({ id: "small" }, signal());
  expect(calls).toEqual(["daily", personal, "small"]);
  service.disconnect();
  expect(await daily(service, signal()).catch(reason)).toBe("signIn");
});

test("the real account client requests only the selected feed and exposes portable track IDs", async () => {
  const requests: string[] = [];
  const service = new Service(env, job => ({ ...client(job), signIn: () => ({
    uid: "10", ticket: "test", name: "本地", channel: "kugou",
  }) }), async (input, init) => {
    const url = new URL(String(input));
    if (url.searchParams.get("userid") !== "10") throw Error("unexpected guest");
    const mode = init?.body ? JSON.parse(String(init.body)).mode : "daily";
    requests.push(url.pathname + "/" + mode);
    const record = { songname: "测试", hash: "B".repeat(32), album_audio_id: 22, album_id: 33 };
    return new Response(JSON.stringify({ status: 1, data: { song_list: [record, record] } }));
  });
  await service.startScan("kugou");
  const { sections } = await daily(service, signal());
  const fm = await radio(service).stationNext!({ id: "small" }, signal());
  expect(fm.length).toBe(1);
  expect(fm[0].id).toBe("kugou-open:" + "B".repeat(32) + "_22_33");
  expect(sections[0].tracks?.[0].id).toBe(fm[0].id);
  expect(requests).toEqual(["/everyday_song_recommend/daily", "/v2/personal_recommend/small"]);
});
