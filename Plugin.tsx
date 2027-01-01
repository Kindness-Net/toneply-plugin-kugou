import { matchTrack } from "./matching";
import type { SourceHost } from "./source";
import { KugouCatalog, shareHosts } from "./catalog";
import { CatalogClient, CatalogError } from "./transport";

const pages = [
  { id: "charts", title: "酷狗榜单" },
  { id: "guofeng", title: "国风歌单" },
  { id: "soundtracks", title: "影视原声" },
] as const;

export default function activate(api: SourceHost) {
  if (api.runtime !== "sources") throw new Error("请使用支持多音源的 Toneply 客户端。");
  const key = "kugou";
  const client = new CatalogClient(() => api.online(key));
  const catalog = new KugouCatalog(client);
  const unregister = api.register({
    runtime: "sources", key, name: "酷狗音乐", shareHosts, catalog, pages,
    description: "浏览公开榜单、歌单、专辑和歌手，搜索曲目。听歌请在酷狗音乐中打开。",
    locales: { en: {
      name: "Kugou Music", home: "Kugou picks", "推荐歌单": "Featured playlists",
      "page.charts": "Kugou charts", "page.guofeng": "Chinese-style playlists", "page.soundtracks": "Soundtracks",
      "酷狗榜单": "Kugou charts", "国风歌单": "Chinese-style playlists", "影视原声": "Soundtracks",
    } },
    async findCover(query, signal) {
      return (await matchTrack(query, signal, catalog.searchSongs.bind(catalog)))?.artwork;
    },
    actions: {
      async home({ page }, signal) {
        const section = pages.find(item => item.id === page);
        if (page !== undefined && !section) throw new CatalogError("missing");
        const lists = page === "charts" ? (await catalog.charts(signal)).slice(0, 12)
          : page === "guofeng" ? (await catalog.searchCollections("国风", "playlist", 0, 12, signal)).rows
          : page === "soundtracks" ? (await catalog.searchCollections("影视原声", "album", 0, 12, signal)).rows
          : await catalog.recommendations(12, undefined, signal);
        return { title: section?.title ?? "酷狗精选", sections: [{ title: section?.title ?? "推荐歌单", lists }] };
      },
    },
    deactivate() { client.cancelAll(); catalog.clear(); },
    url: (kind, id) => catalog.url(kind, id),
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    client.dispose();
    catalog.clear();
    unregister();
  };
}
