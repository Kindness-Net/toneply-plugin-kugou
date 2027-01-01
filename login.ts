import { fail, type Connection, type Session } from "./connection";
import { application, machine, send } from "./gateway";
import { id, text } from "./transport";

const target = "https://h5.kugou.com/apps/loginQRCode/html/index.html?";
const channel = { srcappid: 2919, plat: 4 };

export async function login(job: Connection): Promise<Session> {
  const first = await send(job, "/v2/qrcode", {
    mode: "login", params: { ...channel, appid: 1001, type: 1, qrcode_txt: target + "appid=" + application + "&" },
  });
  const code = first.qrcode || first.key;
  if (typeof code !== "string" || !/^[\w.=-]{1,512}$/.test(code)) fail("format");
  job.show(target + "qrcode=" + encodeURIComponent(code));
  const params = { ...channel, qrcode: code, dev: machine(job) };
  for (let poll = 0; poll < 80; poll++) {
    if (poll) await job.wait(2000);
    const response = await send(job, "/v2/get_userinfo_qrcode", { mode: "login", params });
    const state = Number(response.status);
    if (state === 0) fail("expired");
    if (state === 1) continue;
    if (state === 2) { job.scanned(); continue; }
    if (state !== 4) fail("denied");
    const number = id(response.userid);
    if (!number || typeof response.token !== "string" || !response.token) fail("format");
    const device = typeof response.dfid === "string" && /^[\w-]{1,128}$/.test(response.dfid) ? response.dfid : undefined;
    return { channel: "kugou", name: text(response.nickname, 80) || "酷狗音乐用户", uid: String(number),
      ticket: response.token, device };
  }
  return fail("expired");
}
