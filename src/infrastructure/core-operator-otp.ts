import { spawn } from "node:child_process";
import { join } from "node:path";

export type DeliverOperatorOtp = (code: string, expiresAt: number) => void;

// The constant command never contains the OTP. The child reads it from its private stdin pipe.
const popup = Buffer.from([
  "$ErrorActionPreference = 'Stop'",
  "$code = [Console]::In.ReadLine()",
  "$expires = [long][Console]::In.ReadLine()",
  "$ttl = [Math]::Min(60, [Math]::Floor(($expires - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) / 1000))",
  "if ($code -notmatch '^[0-9]{6}$' -or $ttl -lt 1) { exit 1 }",
  "$shell = New-Object -ComObject WScript.Shell",
  "[void]$shell.Popup($code, [int]$ttl, 'TPA Care+ - Local synthetic OTP', 0x40000)"
].join("\r\n"), "utf16le").toString("base64");

export function createWindowsOtpDelivery(onFailure: () => void): DeliverOperatorOtp {
  const systemRoot = process.env.SystemRoot;
  if (process.platform !== "win32" || !systemRoot) throw new Error("CORE_CONFIG_REJECTED");
  const executable = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return (code, expiresAt) => {
    const child = spawn(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", popup], {
      windowsHide: true, stdio: ["pipe", "ignore", "ignore"], env: { SystemRoot: systemRoot }
    });
    let reported = false;
    function failed() {
      if (reported) return;
      reported = true;
      onFailure();
    }
    child.once("error", failed);
    child.once("exit", (status) => { if (status !== 0) failed(); });
    child.stdin.once("error", failed);
    child.stdin.end(code + "\n" + expiresAt + "\n");
  };
}
