import { discovery } from "./discovery";
import { thread } from "./thread";
import { cloud } from "./cloud";
import { stream, lyrics } from "./media";
import { login } from "./login";
import type { Client } from "./connection";

export const client: Client = job => ({
  ...cloud(job),
  ...thread(job),
  ...discovery(job),
  signIn: () => login(job),
  stream: params => stream(job, params),
  lyrics: params => lyrics(job, params),
});
