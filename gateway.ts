import { createHash } from "crypto";
import { account, encode, fail, type Connection } from "./connection";
import { row, type Query, type Row } from "./transport";

// One protocol throughout a session. These are public protocol identifiers,
// never user credentials. A rejected request ends at this boundary.
export const application = 1005;
export const version = 20489;
export const endpoint = "https://gateway.kugou.com";
const loginEndpoint = "https://login-user.kugou.com";
const markers = { web: "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt", api: "OIlwieks28dk2k092lksi2UIkp" };
export const time = () => Math.floor(Date.now() / 1000);
export function digest(value: string) {
  return createHash("md5").update(value).digest("hex");
}
export function machine(connection: Connection) {
  return BigInt("0x" + digest(connection.deviceID)).toString(10);
}
export function context(job: Connection, clienttime = time()) {
  return { appid: application, clientver: version, mid: machine(job), dfid: job.session?.device || "-", clienttime };
}
export function key(now: number, extra = "") {
  return digest(String(application) + markers.api + version + now + extra);
}

type Input = {
  route?: string;
  params?: Query;
  body?: Row;
  mode?: "login" | "get" | "post" | "comment";
};
export function signature(fields: Query, payload: string, login: boolean) {
  const mark = login ? markers.web : markers.api;
  const hash = createHash("md5").update(mark);
  for (const name of Object.keys(fields).sort()) hash.update(name + "=" + fields[name]);
  return hash.update(payload).update(mark).digest("hex");
}

export function checked(json: unknown, member: boolean) {
  const envelope = row(json);
  const code = Number(envelope.error_code || envelope.errcode || envelope.err_code || 0);
  if (member && [20017, 20018, 34175].includes(code)) fail("expired");
  if (code === 429) fail("limit");
  if (Number(envelope.status) === 0 || (code !== 0 && code !== 200)) fail("denied");
  if (Number(envelope.status) !== 1 && code !== 200 && envelope.data == null && envelope.error_code !== 0) fail("format");
  if (Array.isArray(envelope.data)) return { list: envelope.data } as Row;
  return row(envelope.data ?? envelope);
}

export async function send(job: Connection, path: string, input: Input = {}) {
  const login = input.mode === "login", special = input.mode === "comment";
  const user = !login && job.session ? account(job) : undefined;
  const fields: Query = { ...context(job), uuid: "-" };
  if (user) {
    fields[special ? "kugouid" : "userid"] = user.uid;
    fields[special ? "clienttoken" : "token"] = user.ticket;
  }
  Object.assign(fields, input.params);
  const body = input.body && JSON.stringify(input.body);
  if (special) fields.key = key(Number(fields.clienttime), String(fields.mid) + body);
  else fields.signature = signature(fields, body ?? "", login);
  const url = (login ? loginEndpoint : endpoint) + path + "?" + encode(fields);
  const headers = new Headers({ dfid: String(fields.dfid), mid: String(fields.mid),
    clienttime: String(fields.clienttime), Accept: "application/json" });
  if (input.route) headers.set("x-router", input.route + ".kugou.com");
  if (body !== undefined) headers.set("Content-Type", "application/json; charset=utf-8");
  const response = await job.request(url, { method: login || input.mode === "get" ? "GET" : "POST", headers, body });
  return checked(await response.json(), !!user);
}
