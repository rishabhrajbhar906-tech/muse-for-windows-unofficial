# Pair this PC with Muse (device bridge setup)

This is how the GitHub community ports do Mac-style device pairing on
Windows — notably
[treshepard/muse-desktop-windows](https://github.com/treshepard/muse-desktop-windows)
and its fork
[JackalZheng/deskbridge-windows](https://github.com/JackalZheng/deskbridge-windows)
(MIT). This app implements the same approach: a small authenticated bridge
inside the app (port 8765), bound only to `127.0.0.1` and your Tailscale
addresses, reached by your Muse over your private tailnet. It is never
exposed to your LAN or the internet.

With it on, your Muse can work on this PC like a paired Mac: manage
files, run programs/PowerShell, launch/focus/close apps, screenshot the
screen, click and type — governed by Settings → Computer Use policy,
Blocked apps, Blocked folders and Full Disk Access.

## Steps

1. **Install Tailscale on the PC** — https://tailscale.com/download/windows
   Sign in and leave it running. Your PC gets a `100.x.x.x` address.
2. **Ask your Muse to join your tailnet.** In chat: "Join my Tailscale
   tailnet." Approve its device in the Tailscale admin console / approval
   link it sends you.
3. **Turn on the bridge:** app Settings (Ctrl+,) → Computer Use →
   **Pair this PC with Muse**. Status should list a `100.x.x.x` address.
   If it only shows `127.0.0.1`, Tailscale isn't connected yet.
4. **Install OpenSSH Server on the PC** (admin PowerShell):
   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
   Set-Service sshd -StartupType Automatic
   Start-Service sshd
   # Firewall: SSH only from your tailnet
   New-NetFirewallRule -Name "Muse sshd (Tailscale only)" -DisplayName "Muse sshd (Tailscale only)" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -RemoteAddress 100.64.0.0/10
   ```
5. **Add your Muse's public SSH key.** Ask Muse in chat for its public
   key (one line starting `ssh-ed25519`). Put it in
   `C:\ProgramData\ssh\administrators_authorized_keys` if your Windows
   account is an administrator, otherwise
   `C:\Users\<you>\.ssh\authorized_keys`.
6. **Hand over the connection:** Settings → Computer Use →
   **Copy setup instructions for Muse**, paste them to Muse in chat.
   They contain your Tailscale address, username and the token *file
   path* — never the token itself. Muse SSHes in, reads the token on
   the PC, and calls `http://127.0.0.1:8765` locally, so the token
   never travels over the network or through chat.

## Security — read this

- Anyone with the bridge token can run anything your Windows user can.
  Never paste the token into chat, screenshots or notes.
- The bridge refuses non-Tailscale/non-loopback peers, browser requests
  (Origin/Sec-Fetch), and bad Host headers. Auth failures are rate-limited.
- Every call is audit-logged to `bridge-log.jsonl` in the app data folder
  (Settings → Computer Use → Open log).
- Policy **Ask every time** pops an approval dialog on the PC for exec,
  app launch/kill, UI actions and permanent deletes.
- **Pause bridge** or turn pairing off any time in Settings → Computer Use.
  **Rotate token** invalidates the old token immediately.
- Destructive calls require `"confirm": true`; file delete defaults to
  the Recycle Bin via `/files/trash`.
