# Toneply · 酷狗音乐

在 Toneply 里浏览酷狗的公开榜单、推荐歌单、专辑和歌手，搜索单曲或粘贴支持的分享链接。选中结果后，可从 Toneply 打开相应的酷狗官方页面听歌。

**当前版本只提供公开曲库。** 未接入酷狗账号、站内播放或在线歌词。每次打开榜单或合集最多展示前 100 首，歌手搜索使用平台提供的建议列表。

## 链接和数据

- 支持歌单、榜单、专辑、歌手链接，以及含 `hash` 和 `album_id` 的酷狗单曲链接。插件只解析已知官方域名和路径，再从公开专辑数据核对版本。未找到唯一匹配时不会跳转到同名歌曲。
- 单曲使用 `album_audio_id` 区分版本。榜单与歌单使用不同的编号范围。最近 512 条单曲的链接信息只留在内存中。切换来源或缓存淘汰后，需要重新搜索才能再次打开相应单曲。
- 曲库通过 HTTPS GET 访问 `mobiles.kugou.com/api/v3/` 和 `m.kugou.com/plist/index`。封面使用 `imgessl.kugou.com`。外部页面由宿主在用户操作后打开。

`Plugin.tsx` 只负责注册与注销，`source.ts` 定义所需的 Toneply 接口子集。`catalog.ts` 只向宿主返回可保存的元数据，`transport.ts` 限制每个响应为 2 MiB、单个请求为 9 秒。停用后取消请求、清理定时器与缓存，重新启用时按需加载。

## 安装

从 Toneply 的插件仓库选择「酷狗音乐」，或在来源设置中使用「安装来源插件…」导入受信任的 `.nshpkg`，再选中该来源。插件与宿主共享运行环境，请先查看 `nsh.json` 中的权限。GitHub 源码 ZIP 用于开发，安装时需要签名扩展包。

本项目沿用 [MyGo Music 插件集](https://music.egoist.dev/plugins/) 按来源独立分发的方式，使用 [NSH 扩展](https://nsh.dev/zh-CN/docs/extensions/) 和 Toneply API 1.0。包标识为 `io.github.kiritoxdone.toneply.kugou`，宿主标识为 `io.github.kiritoxdone.toneply`。发布更新时保留标识并递增 `nsh.json` 中的 `build`。

## 开发和测试

准备 NSH 0.12.0 CLI 和 TypeScript 7.1.2，将 `nsh` 加入 `PATH`，将 `NSH_TSC` 设为本地 `tsc` 可执行文件的绝对路径。无需安装 npm 依赖。在仓库根目录执行下列命令。

```sh
nsh --offline check
nsh --offline test
sh scripts/verify.sh
```

`verify.sh` 会执行类型检查、普通和发布模式测试，再用临时密钥生成只适用于本插件的一天期测试证书，打包、验签并核对大小。退出时删除临时目录。正式版 Toneply 只接受由宿主信任的根签发的插件。

如需检查真实曲库，单独执行以下命令。它会向酷狗音乐发送固定的公开查询，检查榜单、歌单、搜索、分享链接和曲目详情。测试不请求音频、歌词或图片，不打开外部网页。默认的离线测试还会连续切换 100 次，检查未决请求和超时计时器是否都已释放。

```sh
sh scripts/metadata.sh
```
