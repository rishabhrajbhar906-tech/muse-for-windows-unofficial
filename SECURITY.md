# Security

The device bridge can run programs on the PC it runs on. Read
SETUP-BRIDGE.md before enabling it.

- Never commit or share `bridge-token.txt`, audit logs, or settings files.
- The bridge binds only to 127.0.0.1 and Tailscale addresses and requires
  a bearer token. Do not expose it to a LAN or the public internet.
- Report security issues privately to the repository owner instead of
  opening a public issue with exploit details.
