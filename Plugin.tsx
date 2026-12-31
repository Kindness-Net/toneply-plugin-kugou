import type { SourceHost } from "./source";
import { KugouCatalog } from "./catalog";
import { CatalogClient } from "./transport";

export default function activate(api: SourceHost) {
  const key = "kugou";
  const client = new CatalogClient(() => api.online(key));
  const catalog = new KugouCatalog(client);
  const unregister = api.register({
    key, name: "酷狗音乐",
    description: "浏览公开榜单、歌单、专辑和歌手，搜索曲目。听歌请在酷狗音乐中打开。",
    playback: "catalog", externalLinks: true,
    deactivate() { client.cancelAll(); catalog.clear(); },
    catalog,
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
