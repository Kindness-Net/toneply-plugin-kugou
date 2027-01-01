import { Buffer } from "buffer";
import { randomBytes } from "crypto";
import { account, encode, fail, type Connection } from "./connection";
import { checked, context, digest, endpoint, key, send, signature, time } from "./gateway";
import { id, type Query, type Row } from "./transport";

// The recipient's public RSA parameter for the standard cloud-list service.
// Web Crypto handles the symmetric part. NSH does not expose RSAES-PKCS1-v1_5,
// so the only RSA operation here is sending a small envelope to this fixed key.
const recipient = Buffer.from(
  "yABu0DhC0mKCCb0xSYTKXtbP4G4wyV+dRwTZxJeR16k1upUOywvI6/X1mU8LrJJ6frFRs8HeNDMD+lOcgxNuzP19flEeLbzhjqqf" +
  "eEybUNRD51hll54KXiFuRsaEBmqNa5mFgLuqItc/V5Aoa7FHQugyRORNttcH/+FixccALUU=", "base64");
const modulus = BigInt("0x" + recipient.toString("hex"));
const utf8 = new TextEncoder();

function seal(data: Row) {
  const message = utf8.encode(JSON.stringify(data));
  const length = recipient.length;
  if (message.length > length - 11) fail("limit");
  const block = new Uint8Array(length);
  block[1] = 2;
  const end = length - message.length - 1;
  // RSAES encryption requires independent non-zero padding bytes.
  for (let i = 2; i < end;) {
    for (const byte of randomBytes(end - i)) if (byte) block[i++] = byte;
  }
  block.set(message, end + 1);
  const input = BigInt("0x" + Buffer.from(block).toString("hex"));
  block.fill(0);
  message.fill(0);
  let power = input;
  // The gateway publishes the fixed public exponent 65537.
  for (let step = 0; step < 16; step++) power = (power * power) % modulus;
  return (power * input % modulus).toString(16).padStart(length * 2, "0");
}

async function cipher(label: string, wide: boolean) {
  const material = digest(label);
  const algorithm = { name: "AES-CBC", iv: utf8.encode(material.slice(16)) };
  const bytes = utf8.encode(wide ? material : material.slice(0, 16));
  const secret = await crypto.subtle.importKey("raw", bytes, "AES-CBC", false, ["encrypt", "decrypt"]);
  bytes.fill(0);
  return {
    async write(value: Row) {
      const body = utf8.encode(JSON.stringify(value));
      return Buffer.from(await crypto.subtle.encrypt(algorithm, secret, body));
    },
    async read(value: ArrayBuffer) {
      const decoded = await crypto.subtle.decrypt(algorithm, secret, value);
      return new TextDecoder("utf-8", { fatal: true }).decode(decoded);
    },
  };
}

export async function editList(job: Connection,
  path: "/v2/delete_list" | "/v1/modify_list" | "/v1/modify_song_sort", payload: Row) {
  const user = account(job);
  const remove = path === "/v2/delete_list";
  const nonce = randomBytes(12).toString("hex");
  const box = await cipher(nonce, false);
  const packet = await box.write(payload);
  const when = time();
  const fields: Query = { ...context(job, when), key: key(when),
    p: seal({ uid: Number(user.uid), aes: nonce, token: user.ticket }).toUpperCase() };
  if (remove) {
    Object.assign(fields, { userid: user.uid, token: user.ticket, last_time: when, last_area: "gztx", uuid: "-" });
    fields.signature = signature(fields, packet.toString("base64"), false);
  }
  const headers = { "Content-Type": "application/json", "x-router": "cloudlist.service.kugou.com",
    dfid: String(fields.dfid), mid: String(fields.mid), clienttime: String(when) };
  const answer = await job.request(endpoint + path + "?" + encode(fields), {
    method: "POST", headers, body: remove ? packet.toString("base64") : packet,
  });
  const bytes = await answer.arrayBuffer();
  const first = new Uint8Array(bytes).find(n => n > 32);
  // Error responses can be ordinary JSON. Check the actual value, since a
  // binary envelope may also happen to start with an opening brace.
  let result;
  if (first === 123) {
    try { result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { /* Binary reply to this same request. */ }
  }
  if (result === undefined) result = JSON.parse(await box.read(bytes));
  if (Number(result?.status) !== 1 && !result?.error_code) fail("format");
  return checked(result, true);
}

export async function follow(job: Connection, params: Row) {
  const user = account(job);
  const singerid = id(params.id);
  if (!singerid || typeof params.on !== "boolean") fail("format");
  const nonce = randomBytes(8).toString("hex");
  const box = await cipher(nonce, true);
  const packed = await box.write({ singerid, token: user.ticket });
  const clienttime = time();
  const path = params.on ? "/followservice/v3/follow_singer" : "/followservice/v3/unfollow_singer";
  await send(job, path, { params: { clienttime },
    body: { singerid, source: 7, plat: 0, userid: Number(user.uid), params: packed.toString("hex"),
      p: seal({ clienttime, key: nonce }) } });
}
