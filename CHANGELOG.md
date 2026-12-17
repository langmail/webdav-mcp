# [1.9.0](https://github.com/langmail/webdav-mcp/compare/v1.8.0...v1.9.0) (2026-12-17)


### Features

* let the agent see the earlier versions of a file ([#89](https://github.com/langmail/webdav-mcp/issues/89)) ([18bb74f](https://github.com/langmail/webdav-mcp/commit/18bb74ffaecfe102998ed47be74e76932ad2a326)), closes [#56](https://github.com/langmail/webdav-mcp/issues/56) [#57](https://github.com/langmail/webdav-mcp/issues/57)

# [1.8.0](https://github.com/langmail/webdav-mcp/compare/v1.7.0...v1.8.0) (2026-12-16)


### Bug Fixes

* share with an ownCloud account by its email address ([#85](https://github.com/langmail/webdav-mcp/issues/85)) ([1542a6c](https://github.com/langmail/webdav-mcp/commit/1542a6cdfbfcea23637042f42c6207e4e5f272ab)), closes [#76](https://github.com/langmail/webdav-mcp/issues/76)


### Features

* let the agent put deleted files back where they were ([#69](https://github.com/langmail/webdav-mcp/issues/69)) ([44fa7ea](https://github.com/langmail/webdav-mcp/commit/44fa7ea023d34fa8cb4bff38367ac3493014639c))

# [1.7.0](https://github.com/langmail/webdav-mcp/compare/v1.6.0...v1.7.0) (2026-12-15)


### Features

* run webdav-mcp from a multi-arch Docker image ([#82](https://github.com/langmail/webdav-mcp/issues/82)) ([7b23b90](https://github.com/langmail/webdav-mcp/commit/7b23b90a83ce985795491ff2876220da36861e68)), closes [#50](https://github.com/langmail/webdav-mcp/issues/50)

# [1.6.0](https://github.com/langmail/webdav-mcp/compare/v1.5.0...v1.6.0) (2026-12-15)


### Features

* serve agents over the network with --http ([#63](https://github.com/langmail/webdav-mcp/issues/63)) ([3c23094](https://github.com/langmail/webdav-mcp/commit/3c23094ee90eee19fccb53880f00857d6a4f7e12)), closes [#49](https://github.com/langmail/webdav-mcp/issues/49)

# [1.5.0](https://github.com/langmail/webdav-mcp/compare/v1.4.0...v1.5.0) (2026-12-15)


### Features

* let the agent share a file or folder with people, once the user confirms ([#77](https://github.com/langmail/webdav-mcp/issues/77)) ([353f765](https://github.com/langmail/webdav-mcp/commit/353f765a7aa101a0ff562a45ce0c3f200564e6bd)), closes [#62](https://github.com/langmail/webdav-mcp/issues/62)

# [1.4.0](https://github.com/langmail/webdav-mcp/compare/v1.3.0...v1.4.0) (2026-12-15)


### Bug Fixes

* **deps:** Bump the npm-minor-and-patch group with 6 updates ([#73](https://github.com/langmail/webdav-mcp/issues/73)) ([01d8d19](https://github.com/langmail/webdav-mcp/commit/01d8d190c23f80c3f1d53d7a88b7951f69f154be))


### Features

* let the agent make a link to a file or folder, once the user confirms ([#72](https://github.com/langmail/webdav-mcp/issues/72)) ([1be907b](https://github.com/langmail/webdav-mcp/commit/1be907b0f643dbb697829d3f88d5026cccc5c55e)), closes [#61](https://github.com/langmail/webdav-mcp/issues/61)

# [1.3.0](https://github.com/langmail/webdav-mcp/compare/v1.2.0...v1.3.0) (2026-12-14)


### Features

* let the agent stop sharing a file or folder ([#71](https://github.com/langmail/webdav-mcp/issues/71)) ([f0713b1](https://github.com/langmail/webdav-mcp/commit/f0713b190a50be3ab83baecddc245c899cb80479)), closes [#60](https://github.com/langmail/webdav-mcp/issues/60)

# [1.2.0](https://github.com/langmail/webdav-mcp/compare/v1.1.0...v1.2.0) (2026-12-14)


### Features

* tell who can open a file or folder on Nextcloud and ownCloud ([#65](https://github.com/langmail/webdav-mcp/issues/65)) ([e2d4de4](https://github.com/langmail/webdav-mcp/commit/e2d4de491983fc61d663077b82796aeaf7a466ee)), closes [#59](https://github.com/langmail/webdav-mcp/issues/59)

# [1.1.0](https://github.com/langmail/webdav-mcp/compare/v1.0.0...v1.1.0) (2026-12-14)


### Features

* let the agent find deleted files in the trash ([#64](https://github.com/langmail/webdav-mcp/issues/64)) ([9e910b5](https://github.com/langmail/webdav-mcp/commit/9e910b52b132c8787d3efd1f95d518a6545259f3))

# [1.0.0](https://github.com/langmail/webdav-mcp/compare/v0.3.0...v1.0.0) (2026-12-14)


* feat(access)!: write nothing to this computer at read-only ([#52](https://github.com/langmail/webdav-mcp/issues/52)) ([f3cb16d](https://github.com/langmail/webdav-mcp/commit/f3cb16d9c912417b4a90f5622cceba8500667a04)), closes [#24](https://github.com/langmail/webdav-mcp/issues/24)


### BREAKING CHANGES

* at the read-only access level, download_file is no longer
offered. Start the server with --access no-delete (or MCP_ACCESS=no-delete)
to download files to this computer.


Claude-Session: https://claude.ai/code/session_01GUiShGHaTVoM1VdQoFhf9u

Co-authored-by: Claude <noreply@anthropic.com>

# [0.3.0](https://github.com/langmail/webdav-mcp/compare/v0.2.0...v0.3.0) (2026-12-08)


### Features

* ship a skill for working with the user's files ([#41](https://github.com/langmail/webdav-mcp/issues/41)) ([799e215](https://github.com/langmail/webdav-mcp/commit/799e21581e2c49ce0f5b942651fb98769b603837)), closes [#11](https://github.com/langmail/webdav-mcp/issues/11)

# [0.2.0](https://github.com/langmail/webdav-mcp/compare/v0.1.0...v0.2.0) (2026-12-08)


### Bug Fixes

* refuse Word and Excel zip bombs in read_file ([#39](https://github.com/langmail/webdav-mcp/issues/39)) ([102c250](https://github.com/langmail/webdav-mcp/commit/102c250a67233a1e4cb505560ce61941b34caa3f)), closes [#22](https://github.com/langmail/webdav-mcp/issues/22)
* **search_files:** use Nextcloud search when WEBDAV_URL is a folder in the account ([#42](https://github.com/langmail/webdav-mcp/issues/42)) ([d41b9d3](https://github.com/langmail/webdav-mcp/commit/d41b9d394a2e75bab3a938e4727759c5185ff6bd)), closes [#20](https://github.com/langmail/webdav-mcp/issues/20)


### Features

* **search_files:** find files from a year by name or modified time in one search ([#38](https://github.com/langmail/webdav-mcp/issues/38)) ([8e07474](https://github.com/langmail/webdav-mcp/commit/8e0747473636461d9213c5bdd357043e4fcb1ab6)), closes [#19](https://github.com/langmail/webdav-mcp/issues/19)

# [0.1.0](https://github.com/langmail/webdav-mcp/compare/v0.0.0...v0.1.0) (2026-12-07)


### Features

* let the agent list a folder and search files by name, kind and date ([#21](https://github.com/langmail/webdav-mcp/issues/21)) ([c5d48cb](https://github.com/langmail/webdav-mcp/commit/c5d48cb65547d1ebd052f4dc8df04395b7fe92e9)), closes [#2](https://github.com/langmail/webdav-mcp/issues/2)
* let the agent move, copy and rename many files at once ([#27](https://github.com/langmail/webdav-mcp/issues/27)) ([e2a8083](https://github.com/langmail/webdav-mcp/commit/e2a808339c847fdf122d41e7c6b499e56888d822)), closes [#5](https://github.com/langmail/webdav-mcp/issues/5)
* let the agent read text files, PDFs, Word documents, Excel sheets and images ([#23](https://github.com/langmail/webdav-mcp/issues/23)) ([6df1c79](https://github.com/langmail/webdav-mcp/commit/6df1c795a6f3f742627e73b2c16b7d9c7bf6eb17)), closes [#3](https://github.com/langmail/webdav-mcp/issues/3)
* let the agent replace a file's content and delete files ([#29](https://github.com/langmail/webdav-mcp/issues/29)) ([85ef163](https://github.com/langmail/webdav-mcp/commit/85ef163b01ec330fafc8fb864687d7f463ce653c)), closes [#6](https://github.com/langmail/webdav-mcp/issues/6)
* let the agent save files, create folders and download files to the computer ([#25](https://github.com/langmail/webdav-mcp/issues/25)) ([2b9cb70](https://github.com/langmail/webdav-mcp/commit/2b9cb7058bf5d0112a4307b5689ea129e7d84466)), closes [#4](https://github.com/langmail/webdav-mcp/issues/4)
* publish 0.1.0 to npm and the MCP Registry, with the full README ([#34](https://github.com/langmail/webdav-mcp/issues/34)) ([c6e6868](https://github.com/langmail/webdav-mcp/commit/c6e6868933236f7d670532c173de89a85240bae2)), closes [#8](https://github.com/langmail/webdav-mcp/issues/8)
* refuse plain http to remote hosts and warn without post-quantum TLS ([#30](https://github.com/langmail/webdav-mcp/issues/30)) ([bed1e89](https://github.com/langmail/webdav-mcp/commit/bed1e899b8f85b03f68c8672e0728c37a20862de)), closes [#28](https://github.com/langmail/webdav-mcp/issues/28)
* set up the server with settings, a WebDAV layer and access levels ([#16](https://github.com/langmail/webdav-mcp/issues/16)) ([c78e07b](https://github.com/langmail/webdav-mcp/commit/c78e07b865dfc56384ef93014ac311afff9aedc3)), closes [#1](https://github.com/langmail/webdav-mcp/issues/1)
