// This second check restricts the service client to its exact operation paths.
// The NSH manifest also contains the public catalog and image capabilities.
const routes = new Set([
  "GET login-user.kugou.com/v2/qrcode",
  "GET login-user.kugou.com/v2/get_userinfo_qrcode",
  "GET lyrics.kugou.com/search",
  "GET lyrics.kugou.com/download",
  "GET gateway.kugou.com/v5/url",
  "GET gateway.kugou.com/pubsongs/v2/get_other_list_file_nofilt",
]);

export function allowedRequest(input: string, method: string) {
  if (!input.startsWith("https://") || /[\\\u0000-\u0020\u007f#]/.test(input)) return false;
  const target = input.split("?", 1)[0].slice(8);
  return routes.has(method + " " + target);
}
