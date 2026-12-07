<p align="center">
  <a href="https://langmail.me/?ref=webdav-mcp">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/langmail/.github/main/assets/wordmark-dark.svg">
      <img alt="Langmail" src="https://raw.githubusercontent.com/langmail/.github/main/assets/wordmark-light.svg" width="120">
    </picture>
  </a>
</p>

<h1 align="center">webdav-mcp</h1>

<p align="center">
  <b>WebDAV MCP server: your AI agent finds, reads, saves and organizes the files on any WebDAV server.</b><br>
  For Nextcloud, ownCloud, Synology and any other WebDAV server, and for any MCP client.
</p>

<p align="center">
  <a href="https://github.com/langmail/webdav-mcp#license"><img alt="License" src="https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://discord.gg/CabhN3xuyk"><img alt="Join us on Discord" src="https://img.shields.io/badge/Join%20us%20on%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" height="40"></a>
</p>

<p align="center">
  <a href="https://github.com/langmail/webdav-mcp/issues">Roadmap</a> ·
  <a href="https://github.com/langmail/caldav-mcp">caldav-mcp</a> ·
  <a href="https://langmail.me/?ref=webdav-mcp">Hosted version</a>
</p>

## Status

webdav-mcp is being built and has no release yet. The
[issues](https://github.com/langmail/webdav-mcp/issues) say what comes first.
Its siblings for calendars, contacts and mail are
[caldav-mcp](https://github.com/langmail/caldav-mcp),
[carddav-mcp](https://github.com/langmail/carddav-mcp) and
[imap-mcp](https://github.com/langmail/imap-mcp).

## Requirements

webdav-mcp needs Node `^22.20.0 || >=24.5.0`, whose bundled OpenSSL offers
post-quantum key exchange (`X25519MLKEM768`) over HTTPS. On a runtime without
it, the server still starts and warns on stderr.

`WEBDAV_URL` should be `https://`. A plain `http://` URL works for this
computer (`localhost`, `127.0.0.1`, `::1`); for any other host the server
refuses it, because the password and files would cross the network
unencrypted. To allow that on purpose, for example for a server on your own
network, set `WEBDAV_ALLOW_HTTP=true`.

## License

MIT OR Apache-2.0, at your option. See [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE).
