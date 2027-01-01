// This second check restricts the service client to its exact operation paths.
// The NSH manifest also contains the public catalog and image capabilities.
const routes = new Set([
  "GET login-user.kugou.com/v2/qrcode",
  "GET login-user.kugou.com/v2/get_userinfo_qrcode",
  "GET lyrics.kugou.com/search",
  "GET lyrics.kugou.com/download",
  "GET gateway.kugou.com/v5/url",
  "GET gateway.kugou.com/pubsongs/v2/get_other_list_file_nofilt",
  "POST gateway.kugou.com/everyday_song_recommend",
  "POST gateway.kugou.com/v2/personal_recommend",
  "POST gateway.kugou.com/v7/get_all_list",
  "POST gateway.kugou.com/v4/get_list_all_file_v3",
  "POST gateway.kugou.com/v1/modify_song_sort",
  "POST gateway.kugou.com/v3/get_list_info",
  "POST gateway.kugou.com/cloudlist.service/v6/add_song",
  "POST gateway.kugou.com/cloudlist.service/v5/add_list",
  "POST gateway.kugou.com/v4/delete_songs",
  "POST gateway.kugou.com/v2/delete_list",
  "POST gateway.kugou.com/v1/modify_list",
  "POST gateway.kugou.com/playhistory/v1/get_songs",
  "POST gateway.kugou.com/playhistory/v1/upload_songs",
  "POST gateway.kugou.com/followservice/v3/follow_singer",
  "POST gateway.kugou.com/followservice/v3/unfollow_singer",
  "POST gateway.kugou.com/mcomment/v1/cmtlist",
  "POST gateway.kugou.com/index.php",
]);

export function allowedRequest(input: string, method: string) {
  if (!input.startsWith("https://") || /[\\\u0000-\u0020\u007f#]/.test(input)) return false;
  const target = input.split("?", 1)[0].slice(8);
  return routes.has(method + " " + target);
}
