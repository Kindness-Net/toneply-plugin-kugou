import { Canvas, cleanup, Text, View } from "nsh";
import type { SettingsKit } from "./source";
import type { Service } from "./service";

function LoginCode(props: { rows: string[] }) {
  const size = () => (props.rows.length + 8) * Math.max(1, Math.floor(158 / (props.rows.length + 8)));
  return <Canvas style={{ width: size(), height: size(), flexShrink: 0 }} draw={(ctx, { width }) => {
    const rows = props.rows;
    const pitch = width / (rows.length + 8);
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, width);
    ctx.fillStyle = "#000000";
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length; x++) {
        if (row[x] === "1") ctx.fillRect((x + 4) * pitch, (y + 4) * pitch, pitch, pitch);
      }
    }
  }} />;
}

export function accountSettings(service: Service, kit: SettingsKit) {
  const { Option, c, row, Pill } = kit;
  cleanup(() => service.cancelScan());
  const waiting = () => service.status() === "connecting";
  return <>
    <Option text="酷狗音乐账号" last detail={service.notice()}>
      <If when={service.connected()} else={
        <If when={waiting()} else={
          <View style={{ ...row, gap: 6 }}>
            <Pill id="kugou-login" height={29} font={12} text="扫码登录" primary onPress={() => void service.startScan("kugou")} />
          </View>
        }>
          <Pill id="cancel-login" height={29} font={12} text="取消扫码" onPress={() => service.cancelScan()} />
        </If>
      }>
        <Pill id="disconnect-music" height={29} font={12} text="退出登录" onPress={() => service.disconnect()} />
      </If>
    </Option>
    <If when={waiting() && service.matrix().length > 0}>
      <View style={{ ...row, paddingHorizontal: 15, paddingVertical: 12, justifyContent: "center" }}>
        <LoginCode rows={service.matrix()} />
      </View>
    </If>
    <Text style={{ fontSize: 12, lineHeight: 18, color: c().dim, paddingHorizontal: 15, paddingBottom: 11 }}>
      登录仅在本次运行中有效。退出登录、停用来源或关闭应用时会清除会话。
    </Text>
  </>;
}
