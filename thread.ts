import { account, collection, fail, type Connection, type Actions } from "./connection";
import { send } from "./gateway";
import { id, row, text, type Query } from "./transport";

const songDiscussion = "fc4be23b4e972707f36b8a828a93ba8a";
const perPage = 30;
function song(key: unknown) {
  if (typeof key !== "string") fail("unmatched");
  return id(/^(?:[A-F0-9]{32})?_(\d{1,16})_\d{1,16}$/.exec(key)?.[1]) ?? fail("unmatched");
}
async function read(job: Connection, mixsongid: number, p: number, pagesize: number) {
  const data = await send(job, "/mcomment/v1/cmtlist", { params: {
    p, pagesize, mixsongid, code: songDiscussion, ver: 6, extdata: "0",
    show_classify: 1, show_hotword_list: 1, need_show_image: 1,
  } });
  if (data.mixsongid != null && id(data.mixsongid) !== mixsongid) fail("unmatched");
  const rows = collection(data.list ?? data.comments ?? data.weightList ?? [], 100);
  return { data, rows };
}

export function thread(job: Connection): Pick<Required<Actions>, "comments" | "postComment"> {
  return {
    async comments(input) {
      const from = Number(input.offset);
      if (!Number.isSafeInteger(from) || from < 0 || from % perPage) fail("format");
      const { data, rows } = await read(job, song(input.trackId), 1 + from / perPage, perPage);
      const total = Number(data.count ?? data.combine_count);
      return {
        comments: rows.map(c => ({
          id: String(c.id || c.cmtid || ""), text: c.content, author: c.user_name || c.username,
          likes: row(c.like).count ?? c.like_count, liked: c.is_like === 1,
        })),
        more: Number.isSafeInteger(total) ? from + perPage < total : rows.length === perPage,
      };
    },
    async postComment(input) {
      const user = account(job), mix = song(input.trackId);
      const content = input.text;
      if (typeof content !== "string" || !content.trim() || content.length > 2000) fail("format");
      const { data, rows } = await read(job, mix, 1, 1);
      const first = rows[0] ?? {};
      const target = id(data.childrenid || first.special_child_id);
      if (!target) fail("unavailable");
      const params: Query = { r: "commentsv3/add", ver: 6, code: songDiscussion, childrenid: target };
      const title = text(first.special_child_name || first.song_show_text, 180);
      if (title) params.childrenname = title;
      const result = await send(job, "/index.php", {
        mode: "comment", route: "m.comment.service", params,
        body: { data: { album_audio_id: mix, content, images: [] } },
      });
      const key = result.addid || result.id || result.cmtid || row(result.data).id;
      if (!key) fail("unavailable");
      return { id: String(key), text: content, author: user.name };
    },
  };
}
