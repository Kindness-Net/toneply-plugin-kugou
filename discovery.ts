import { account, collection, fail, type Actions, type Connection } from "./connection";
import { context, key, send } from "./gateway";
import { recording } from "./media";
import type { Row } from "./transport";

function tracks(data: Row) {
  const entries = collection(data.song_list ?? data.songs ?? data.info ?? data.list);
  return entries.map(recording);
}
export function discovery(job: Connection): Pick<Required<Actions>, "daily" | "stations" | "stationNext"> {
  return {
    stations: () => [{ id: "normal" }, { id: "small" }],
    async daily() {
      account(job);
      const result = await send(job, "/everyday_song_recommend", {
        route: "everydayrec.service", params: { platform: "ios" },
      });
      return tracks(result);
    },
    async stationNext({ id: mode }) {
      const user = account(job);
      if (mode !== "normal" && mode !== "small") fail("unavailable");
      const userid = Number(user.uid);
      const sent = Date.now();
      const body = { ...context(job, sent), mode, action: "play", userid, kguid: userid,
        token: user.ticket, key: key(sent), platform: "ios", area_code: 1, m_type: 1,
        recommend_source_locked: 0, song_pool_id: 0, callerid: 0, remain_songcnt: 0, is_overplay: 0 };
      const result = await send(job, "/v2/personal_recommend", { route: "persnfm.service", body });
      return tracks(result);
    },
  };
}
