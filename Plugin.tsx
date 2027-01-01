import { daily, radio } from "./radio";
import { discussion } from "./comments";
import { CloudLibrary, memberActions } from "./library";
import { qualities, Recordings } from "./recording";
import { accountSettings } from "./Settings";
import { Service } from "./service";
import { matchTrack } from "./matching";
import type { SourceHost } from "./source";
import { categories, KugouCatalog, shareHosts } from "./catalog";
import { CatalogClient, CatalogError } from "./transport";

const pages = [
  { id: "charts", title: "酷狗榜单" },
  { id: "albums", title: "新碟上架" },
  { id: "singers", title: "歌手精选" },
  { id: "guofeng", title: "国风歌单" },
  { id: "soundtracks", title: "影视原声" },
  { id: "audiobooks", title: "有声书" },
] as const;

const memberPages = [{ id: "daily", title: "每日推荐" }, ...pages] as const;

export default function activate(api: SourceHost) {
  if (api.runtime !== "sources") throw new Error("请使用支持多音源的 Toneply 客户端。");
  const key = "kugou";
  const client = new CatalogClient(() => api.online(key));
  const catalog = new KugouCatalog(client);
  const service = new Service(api);
  const recordings = new Recordings(service, catalog);
  const library = new CloudLibrary(service, recordings);
  const unregister = api.register({
    requiresAccount: [...memberActions, "postComment", "fm", "stationNext"],
    account: {
      status: () => service.status(), connected: () => service.connected(),
      disconnect: () => service.disconnect(), cancelScan: () => service.cancelScan(),
    },
    settings: kit => accountSettings(service, kit),
    runtime: "sources", key, name: "酷狗音乐", shareHosts, catalog, categories,
    get pages() { return service.connected() ? memberPages : pages; },
    description: "浏览新碟、歌手、分类歌单和有声书，搜索播客与分集，按地区与风格查看榜单，在播放器中选择音质、查看逐字歌词和译文。",
    locales: { en: {
      "page.daily": "Daily recommendations", "每日推荐": "Daily recommendations",
      name: "Kugou Music", home: "Kugou picks", "推荐歌单": "Featured playlists",
      "page.audiobooks": "Audiobooks", "有声书": "Audiobooks",
      "page.albums": "New releases", "page.singers": "Featured artists",
      "新歌与热门": "New and trending", "地区榜": "Regional charts", "风格榜": "Genres",
      "新碟上架": "New releases", "歌手精选": "Featured artists",
      "page.charts": "Kugou charts", "page.guofeng": "Chinese-style playlists", "page.soundtracks": "Soundtracks",
      "酷狗榜单": "Kugou charts", "国风歌单": "Chinese-style playlists", "影视原声": "Soundtracks",
    } },
    // The host checks a matched cover against these exact image origins.
    permissions: { network: [
      { host: "imgessl.kugou.com", pathPrefix: "/stdmusic/", methods: ["GET"] },
      { host: "imgessl.kugou.com", pathPrefix: "/soft/collection/", methods: ["GET"] },
      { host: "imgessl.kugou.com", pathPrefix: "/mcommon/", methods: ["GET"] },
    ] },
    qualities,
    resolve: (track, signal, quality) => recordings.resolve(track, signal, quality),
    lyrics: (track, signal) => recordings.lyrics(track, signal),
    async findLyrics(query, signal) {
      const match = await matchTrack(query, signal, catalog.searchSongs.bind(catalog));
      if (match) return recordings.lyrics(match, signal);
    },
    async findCover(query, signal) {
      const track = await matchTrack(query, signal, catalog.searchSongs.bind(catalog));
      if (track) return catalog.coverFor(track, signal);
    },
    actions: {
      ...radio(service),
      ...library.actions,
      ...discussion(service, recordings),
      async profile() { return service.profile(); },
      async signOut() { service.disconnect(); },
      shows: ({ query, offset }, signal) => catalog.shows(query, offset, signal),
      show: ({ id, offset }, signal) => catalog.show(id, offset, signal),
      async home({ page }, signal) {
        if (page === "daily") return daily(service, signal);
        const section = pages.find(item => item.id === page);
        if (page !== undefined && !section) throw new CatalogError("missing");
        if (page === "charts") return { title: "酷狗榜单", sections: await catalog.chartHome(signal) };
        const lists = page === "albums" ? await catalog.featured("album", signal)
          : page === "singers" ? await catalog.featured("artist", signal)
          : page === "audiobooks" ? (await catalog.spokenAlbums("有声书", 0, 12, signal)).rows
          : page === "guofeng" ? (await catalog.searchCollections("国风", "playlist", 0, 12, signal)).rows
          : page === "soundtracks" ? (await catalog.searchCollections("影视原声", "album", 0, 12, signal)).rows
          : await catalog.recommendations(12, undefined, signal);
        return { title: section?.title ?? "酷狗精选", sections: [{ title: section?.title ?? "推荐歌单", lists }] };
      },
    },
    deactivate() { service.deactivate(); client.cancelAll(); catalog.clear(); },
    url: (kind, id) => catalog.url(kind, id),
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    service.dispose();
    client.dispose();
    catalog.clear();
    unregister();
  };
}
