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

## Supported servers

### Tested

Every pull request runs each tool against these servers in CI
([`scripts/smoke-server.sh`](scripts/smoke-server.sh) starts them).

| Server | `WEBDAV_URL` | `WEBDAV_USERNAME` | Password | What differs |
| --- | --- | --- | --- | --- |
| [Nextcloud](https://docs.nextcloud.com/server/latest/user_manual/en/files/access_webdav.html) | `https://cloud.example.com/remote.php/dav/files/<user>/` | Your user ID, as Files › Settings › WebDAV shows it in the URL | An app password (Settings › Security › Devices & sessions); required with two-factor login | `search_files` uses the server's search, one request for the whole tree. Deleted files go to the trash. |
| [Stalwart](https://stalw.art/docs/collaboration/file-storage) | `https://mail.example.com/dav/file/you%40example.com/`, with the account's full address in the path | Your full email address | Your account password, or an app password from the account settings | Uploads above about 25 MB are refused by default. No search across the tree, so `search_files` walks the folders. Deletions are permanent. |
| [Apache httpd](https://httpd.apache.org/docs/2.4/mod/mod_dav.html) with mod_dav | The URL your administrator set up, such as `https://files.example.com/dav/` | The user in the server's password file | That user's password | `search_files` walks the folders. Deletions are permanent. |
| [rclone serve webdav](https://rclone.org/commands/rclone_serve_webdav/) | `http://127.0.0.1:8080/` or wherever it listens | `--user` | `--pass` | `search_files` walks the folders. Deletions are permanent. |

### Not tested

These offer WebDAV and should work; the URLs are the ones the providers
document. Tell us in an [issue](https://github.com/langmail/webdav-mcp/issues)
if one does not.

| Server | `WEBDAV_URL` | Notes |
| --- | --- | --- |
| Synology DSM | `https://nas.example.com:5006/` | Install the WebDAV Server package and enable HTTPS; log in with your DSM user. |
| ownCloud | `https://cloud.example.com/remote.php/dav/files/<user>/` | Use an app password with two-factor login. Deleted files go to the trash. |
| OpenCloud | `https://cloud.example.com/remote.php/webdav/` | The administrator has to enable basic auth (`PROXY_ENABLE_BASIC_AUTH=true`). |
| Fastmail | `https://myfiles.fastmail.com/` | Your Fastmail address and an app password with Files access. |
| Hetzner Storage Box | `https://<user>.your-storagebox.de/` | Enable WebDAV in the Storage Box settings; the username is `u123456`-style. |
| Koofr | `https://app.koofr.net/dav/Koofr/` | An app password from Preferences › Password. |
| pCloud | `https://ewebdav.pcloud.com/` (EU) or `https://webdav.pcloud.com/` (US) | Your pCloud email and password. |
| mailbox.org | `https://dav.mailbox.org/servlet/webdav.infostore/` | Your full mailbox.org address. |
| kDrive | `https://<kdrive-id>.connect.kdrive.infomaniak.com/` | An app password when two-factor login is on. |
| Yandex Disk | `https://webdav.yandex.ru/` | An app password for Files. |

### No WebDAV

Google Drive, Dropbox, iCloud Drive, OneDrive and Box offer no WebDAV
access, so webdav-mcp cannot reach them.

## License

MIT OR Apache-2.0, at your option. See [LICENSE-MIT](LICENSE-MIT) and [LICENSE-APACHE](LICENSE-APACHE).
