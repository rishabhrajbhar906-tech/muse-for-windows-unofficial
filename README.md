# Muse for Windows (unofficial port) — v2.3.0

Exactly the Muse Mac app's features, ported to Windows. Nothing more.

The Mac app is the muse.ai web app in a native window, plus native pieces
on top. This port does the same on Windows: the real muse.ai inside
(your account, Chat, Feed, Ideas, Goals, Library, Artifacts, Connectors,
Wallet, Secure credentials, Permissions, Approvals, Identity, Mail — all
the web app's, same as Mac), with the Mac native pieces recreated:

| Mac app | Windows port |
|---|---|
| Menu-bar icon: Open Muse, Quick chat, Voice dictation, Check for updates…, Quit (no Settings/Log out row) | System-tray icon, identical menu |
| Quick chat: Option+Space, card over front app, press again to close, drop files in, key changeable in Settings → General → Shortcuts | Alt+Space, same behaviour, key changeable in the same place |
| Floating button (off on new install; Settings → General), stays on screen, reopens window, drop files on it | Same |
| Dictation anywhere: hold fn (push to talk) / tap (hands-free), keys in Settings → Dictation, Voice controls row there | Ctrl+Shift+Space (Windows has no claimable fn key), push-to-talk + hands-free modes, keys + Voice controls in Settings → Dictation, pastes into the app in front |
| Settings → General: Run on startup, Show in menu bar, Show floating button, Allow notifications, About + Check for updates | Same (menu bar = system tray) |
| Settings → File system access: Full Disk Access; Mail/Messages/Notes/WhatsApp Read only / Read and interact / Off; Blocked folders | Same tab, same controls; blocked folders enforced |
| Settings → Permissions, local apps under "On this Mac" | Same, "On this PC" |
| Settings → Computer use: Accessibility + Screen Recording status, per-command policy, Keep screen awake, Blocked apps | Same tab, same controls; keep-awake works |
| Settings opens with Cmd+, ; Log out last in Settings list and in Muse menu above Quit | Ctrl+, ; Log out in both places |
| Closing the window does not quit | Same (minimizes to tray) |
| No push notifications; notify only while running | Same |
| App updates itself; Check for updates in menu bar, Muse menu, Settings → General | Check for updates in tray, Settings → General (opens Meta's download page) |
| Mac app, ported to Windows UI | Windows 11 caption buttons, Segoe UI, Mica, Windows Settings-style sidebar, Muse logo icon, light/dark follows Windows |

## Device pairing (the Mac feature Meta doesn't offer on Windows)

Solved the way the GitHub community ports do it —
[treshepard/muse-desktop-windows](https://github.com/treshepard/muse-desktop-windows)
and [JackalZheng/deskbridge-windows](https://github.com/JackalZheng/deskbridge-windows)
(MIT): an authenticated local bridge inside the app (port 8765), bound
only to 127.0.0.1 + your Tailscale addresses, so your Muse can work on
this PC over your private tailnet — files, programs/PowerShell, apps,
windows, screenshot, click/type — under the Computer Use policy, blocked
apps/folders and Full Disk Access settings. Turn it on in
Settings → Computer Use → Pair this PC, then follow **SETUP-BRIDGE.md**.

What still has no Windows equivalent: the Mac app's native reading of
Mail/Messages/Notes/WhatsApp stores. The bridge gives your Muse file and
app access to reach the Windows equivalents (Outlook, Phone Link,
OneNote, WhatsApp) instead.

## Run

Unzip `Muse-for-Windows-FINAL.zip`, run `Muse for Windows.exe`,
sign in. Unsigned, so SmartScreen may warn once: More info → Run anyway.

Or build an installer: install Node.js LTS, double-click
`build-windows.bat`.

Settings: `%APPDATA%\muse-for-windows\settings.json`.
Unofficial, not affiliated with Meta.
