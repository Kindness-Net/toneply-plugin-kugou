import { test, expect } from "nsh/test";
import { client } from "./client";
import { Service } from "./service";

const env = { online: () => true, settingsOpen: () => true, changed() {} };
function json(data: unknown) { return new Response(JSON.stringify({ status: 1, data })); }
function flow(states: number[]) {
  const urls: URL[] = [];
  const steps: string[] = [];
  const service = new Service(env, job => client({ ...job, wait: async () => { steps.push(service.notice()); } }),
    async input => {
      const url = new URL(String(input));
      urls.push(url);
      if (url.pathname === "/v2/qrcode") return json({ qrcode: "test_only" });
      if (!service.matrix().length || url.searchParams.get("qrcode") !== "test_only") throw Error("no prompt");
      if (!states.length) throw Error("unexpected retry");
      return json({ status: states.shift(), userid: 12, token: "sample", nickname: "测试", dfid: "test-device" });
    });
  return { service, urls, steps };
}

test("a scan keeps one device and one login channel through confirmation", async () => {
  const { service, urls, steps } = flow([1, 2, 4]);
  await service.startScan("kugou");
  expect(service.profile()).toEqual({ name: "测试" });
  expect(service.matrix().length).toBe(0);
  expect(steps.length).toBe(2);
  expect(steps[1]).toBe("已扫码，请在手机上确认。");
  expect(urls.map(u => u.searchParams.get("appid"))).toEqual(["1001", "1005", "1005", "1005"]);
  expect(new Set(urls.map(u => u.searchParams.get("mid"))).size).toBe(1);
  expect(urls.every(url => url.hostname === "login-user.kugou.com" && !url.searchParams.has("token"))).toBe(true);
  expect(urls.every(url => /^[a-f0-9]{32}$/.test(url.searchParams.get("signature") ?? ""))).toBe(true);
  service.disconnect();
  expect(service.profile()).toBeNull();
});

test("expired or refused scans cannot save the response token or retry", async () => {
  for (const state of [0, 3, 9]) {
    const { service, urls } = flow([state, 4]);
    await service.startScan("kugou");
    expect(urls.length).toBe(2);
    expect(service.profile()).toBeNull();
    expect(service.status()).toBe("disconnected");
    expect(service.matrix().length).toBe(0);
  }
});

test("verification stops at the first challenge without creating another device", async () => {
  const paths: string[] = [];
  const service = new Service(env, undefined, async url => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    if (path === "/v2/qrcode") return json({ key: "fixture" });
    return new Response(JSON.stringify({ error_code: 20028, status: 0 }));
  });
  await service.startScan("kugou");
  expect(paths).toEqual(["/v2/qrcode", "/v2/get_userinfo_qrcode"]);
  expect(service.profile()).toBeNull();
});

test("closing the panel aborts the outstanding poll and removes the QR grid", async () => {
  let finish!: () => void;
  const polling = new Promise<void>(done => { finish = done; });
  let signal: AbortSignal | null | undefined;
  const service = new Service(env, undefined, async (input, init) => {
    if (String(input).includes("/qrcode?")) return json({ qrcode: "fixture" });
    signal = init?.signal;
    finish();
    return new Promise<Response>(() => {});
  });
  const scan = service.startScan("kugou");
  await polling;
  expect(service.matrix().length > 0).toBe(true);
  service.cancelScan();
  await scan;
  expect(signal?.aborted).toBe(true);
  expect(service.matrix()).toEqual([]);
  expect(service.status()).toBe("disconnected");
});
