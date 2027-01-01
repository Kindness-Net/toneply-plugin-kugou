import { client } from "./client";
import { expect, test } from "nsh/test";
import { KugouCatalog } from "./catalog";
import { discussion } from "./comments";
import { Recordings } from "./recording";
import { Service, ServiceError } from "./service";
import { CatalogClient } from "./transport";

const env = { online: () => true, settingsOpen: () => true, changed() {} };
const signal = () => new AbortController().signal;
const issue = (e: unknown) => e instanceof ServiceError ? e.reason : "other";
const none = async () => { throw Error("unexpected network"); };
const create = (service: Service) => discussion(service, new Recordings(service,
  new KugouCatalog(new CatalogClient(() => true, none))));

test("provider pagination advances past invalid comments and keeps the exact version", async () => {
  const requests: string[] = [];
  const service = new Service(env, undefined, async (source, options) => {
    const url = new URL(String(source)), p = url.searchParams;
    requests.push([options?.method, url.pathname, p.get("mixsongid"), p.get("p")].join(" "));
    return new Response(JSON.stringify({ status: 1, data: { count: 35, list: [
      { id: "c" + p.get("p"), content: "示例", user_name: "甲", like: { count: 5 }, user_pic: "private" },
      { id: "c" + p.get("p"), content: "重复" }, { content: "缺失编号" },
    ] } }));
  });
  const api = create(service);
  const first = await api.comments!({ trackId: "kugou:77", offset: 0 }, signal());
  expect(first.rows).toEqual([{ id: "c1", text: "示例", author: "甲", likes: 5, liked: false }]);
  expect(first.more).toBe(true);
  const second = await api.comments!({ trackId: "kugou-open:" + "A".repeat(32) + "_77_20", offset: first.nextOffset! }, signal());
  expect(second.rows[0].id).toBe("c2");
  expect(second.more).toBe(false);
  expect(requests).toEqual(["POST /mcomment/v1/cmtlist 77 1", "POST /mcomment/v1/cmtlist 77 2"]);
});

test("only signed-in, explicit posts reach the provider once and require a server-issued ID", async () => {
  const events: unknown[] = [];
  const service = new Service(env, () => ({
    signIn(channel) { return { channel, uid: "123", ticket: "fixture", name: "甲" }; },
    postComment(input) {
      events.push(input);
      return { id: events.length === 1 ? "c-1" : "", text: input.text, author: "甲", private: "hidden" };
    },
  }), none);
  const api = create(service);
  const input = { trackId: "kugou:77", text: " 确认 " };
  expect(await api.postComment!(input, signal()).catch(issue)).toBe("signIn");
  await service.startScan("kugou");
  expect(await api.postComment!({ ...input, trackId: "qqmusic:77" }, signal()).catch(issue)).toBe("unmatched");
  expect(await api.postComment!({ ...input, text: " " }, signal()).catch(issue)).toBe("format");
  expect(await api.postComment!(input, signal())).toEqual({ id: "c-1", author: "甲", text: "确认", liked: false, likes: 0 });
  expect(events).toEqual([{ trackId: "_77_0", text: "确认" }]);
  expect(await api.postComment!(input, signal()).catch(issue)).toBe("unavailable");
  expect(events.length).toBe(2);
});

test("a post requires the intended discussion and never repeats after an incomplete receipt", async () => {
  let goodTarget = false;
  let goodReceipt = false;
  const writes: string[] = [];
  const service = new Service(env, job => ({ ...client(job),
    signIn: () => ({ uid: "44", channel: "kugou", name: "甲", ticket: "test-only" }),
  }), async (input, init) => {
    const url = new URL(String(input));
    const response = (data: unknown) => new Response(JSON.stringify({ status: 1, data }));
    if (url.pathname === "/mcomment/v1/cmtlist") return response({ mixsongid: goodTarget ? 77 : 76, childrenid: 15 });
    const payload = JSON.parse(String(init?.body)).data;
    if (url.searchParams.get("childrenid") !== "15" || url.searchParams.get("clienttoken") !== "test-only" ||
      url.searchParams.has("token") || payload.album_audio_id !== 77) throw Error("wrong target");
    writes.push(payload.content);
    return response(goodReceipt ? { addid: 19 } : {});
  });
  await service.startScan("kugou");
  const api = create(service);
  const run = () => api.postComment!({ trackId: "kugou:77", text: "测试" }, signal());
  expect(await run().catch(issue)).toBe("unmatched");
  expect(writes.length).toBe(0);
  goodTarget = true;
  expect(await run().catch(issue)).toBe("unavailable");
  expect(writes.length).toBe(1);
  goodReceipt = true;
  expect((await run()).id).toBe("19");
  expect(writes).toEqual(["测试", "测试"]);
});
