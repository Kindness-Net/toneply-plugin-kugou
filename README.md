# Toneply · 酷狗音乐

在 Toneply 里浏览酷狗的公开榜单、推荐歌单、专辑和歌手，搜索单曲或粘贴支持的分享链接。选中结果后，可从 Toneply 打开相应的酷狗官方页面听歌。

**当前版本只提供公开曲库。** 未接入酷狗账号、站内播放或在线歌词。每次打开榜单或合集最多展示前 100 首，歌手搜索使用平台提供的建议列表。

**v0.1.0 · build 3 · Toneply API 1.0**　适用于 Toneply v0.1.1 的 `sources` 运行时。本文说明当前源码的能力。公开目录中的旧构建不包含下述全部功能。

## 发现与搜索

- 「酷狗精选」来自平台的推荐歌单。「酷狗榜单」展示公开排行。「国风歌单」「影视原声」分别用固定主题词查询公开歌单和专辑。各页按需读取一份目录数据，来源名和栏目提供英文标题。
- 输入建议使用一次公开单曲搜索，最多检查前 8 条记录，仅返回与关键词匹配的曲名、歌手或专辑名，不写入分享链接缓存。
- 单曲、歌单和专辑的翻页依据原始记录数与平台总数。重复项和无效项也占用页内位置。歌手建议一次返回列表，按当前偏移量在本地取页。

## 链接和数据

- 支持 `www.kugou.com`、`m.kugou.com`、`kugou.com` 的歌单、榜单、专辑、歌手链接，以及含 `hash` 和 `album_id` 的酷狗单曲链接。插件只解析已知官方域名和路径，再从公开专辑数据核对版本。未找到唯一匹配时不会跳转到同名歌曲。
- 单曲编号采用 `kugou:<album_audio_id>` 区分版本，合集带有 `kugou` 来源标识。榜单与歌单使用不同的编号范围。最近 512 条单曲的链接信息只留在内存中。浏览其他来源不会清空缓存。停用、卸载或缓存淘汰后，需要重新搜索才能再次打开相应单曲。
- 曲库通过 HTTPS GET 访问 `mobiles.kugou.com/api/v3/` 和 `m.kugou.com/plist/index`。封面使用 `imgessl.kugou.com`。外部页面由宿主在用户操作后打开。

`Plugin.tsx` 负责注册、导航和注销，`source.ts` 是可独立编译的 Toneply 类型声明。`catalog.ts` 只向宿主返回可保存的元数据，`transport.ts` 限制每个响应为 2 MiB、单个请求为 9 秒。停用后取消请求、清理定时器与缓存，重新启用时按需加载。

## 安装

使用支持多音源的 Toneply，在来源设置中导入受信任的签名扩展包 `.nshpkg` 并启用。源码 ZIP 用于开发，不能直接安装。插件和宿主共享运行环境，安装前请核对 `nsh.json` 列出的权限。

本项目沿用 [MyGo Music 插件集](https://music.egoist.dev/plugins/) 按来源独立分发的方式，使用 [NSH 扩展](https://nsh.dev/zh-CN/docs/extensions/) 和 Toneply API 1.0。包标识为 `io.github.kiritoxdone.toneply.kugou`，宿主标识为 `io.github.kiritoxdone.toneply`。发布更新时保留标识并递增 `nsh.json` 中的 `build`。

## 开发和测试

准备 NSH 0.12.0 CLI 和 TypeScript 7.1.2，将 `nsh` 加入 `PATH`，将 `NSH_TSC` 设为本地 `tsc` 可执行文件的绝对路径。无需安装 npm 依赖。在仓库根目录执行下列命令。

```sh
nsh --offline check
nsh --offline test
sh scripts/verify.sh
```

`verify.sh` 会执行类型检查、普通和发布模式测试，再用临时密钥生成只适用于本插件的一天期测试证书，打包、验签并核对大小。退出时删除临时目录。正式版 Toneply 只接受由宿主信任的根签发的插件。

如需短时检查公开目录，运行 `sh scripts/metadata.sh --discovery`。脚本在独立临时项目中使用固定关键词和公开数据，限时 15 秒，核对搜索建议、首页栏目、来源 ID 和分页，日志只显示数量或本地错误提示。

如需完整检查公开曲库，单独执行以下命令。它会向酷狗音乐发送固定的公开查询，检查榜单、歌单、搜索、分享链接和曲目详情。测试不请求音频、歌词或图片，不打开外部网页。默认的离线测试还会连续停用和启用 100 次，检查未决请求和超时计时器是否都已释放。

```sh
sh scripts/metadata.sh
```

## 社区实现对照

参考 [bitbyte404 的搜索、建议与发现页流程](https://github.com/bitbyte404/mygo-music-kugou-lite/blob/37b57081636e/index.js#L711-L840) 和[混合音源的分源分页设计](https://github.com/hiSlowMo/neteaseXqqmusic/blob/459f4c02f430/README.md)，分离轻量建议与搜索结果，按栏目取数，测试去重、跨页部分失败与同号不同版本。实现复用本仓已声明的公开目录，不增加网络域名或接入社区插件的账号与写入功能。
