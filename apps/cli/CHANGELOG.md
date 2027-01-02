# Changelog

## [2.6.0](https://github.com/masumi-network/sokosumi/compare/cli-v2.5.0...cli-v2.6.0) (2027-01-02)


### Features

* **cmo:** alexa review queue by due time, human calls, stuck posts, media upload ([#10142](https://github.com/masumi-network/sokosumi/issues/10142)) ([4a7c08e](https://github.com/masumi-network/sokosumi/commit/4a7c08e3a82715a0b37bd503ea393d5bd190bcd7))
* **core:** email approval links to the owner ([#10128](https://github.com/masumi-network/sokosumi/issues/10128)) ([bfaf8fc](https://github.com/masumi-network/sokosumi/commit/bfaf8fca1eefd57dd401318cd9452594c4498d9c))
* **core:** let platform admins post in a chat as the customer's Cuso ([#10110](https://github.com/masumi-network/sokosumi/issues/10110)) ([2f1e32e](https://github.com/masumi-network/sokosumi/commit/2f1e32e9ecc3cc2c55827b58cbaf544d4a4e1e1d))
* **seo:** check brand and page evidence and enforce task access in Core ([#10085](https://github.com/masumi-network/sokosumi/issues/10085)) ([acf3433](https://github.com/masumi-network/sokosumi/commit/acf343331ac88a4a63e24313f6c06f2ba174bdd9))


### Bug Fixes

* **core:** refuse approval requests for Search ad changes ([#10136](https://github.com/masumi-network/sokosumi/issues/10136)) ([b3920de](https://github.com/masumi-network/sokosumi/commit/b3920de2c1b43ff153eb3e123eab20ce1154fb53))

## [2.5.0](https://github.com/masumi-network/sokosumi/compare/cli-v2.4.1...cli-v2.5.0) (2026-12-25)


### Features

* **cli,core:** expose coworker grant read and stop controls over CLI and MCP per ADR 0077 ([#9691](https://github.com/masumi-network/sokosumi/issues/9691)) ([b874d48](https://github.com/masumi-network/sokosumi/commit/b874d48747746ac0951c714b2cab146e6ecb8291))
* **cmo:** catch post faults a human reviewer fixed (cmo-v45) ([#9948](https://github.com/masumi-network/sokosumi/issues/9948)) ([0cf0602](https://github.com/masumi-network/sokosumi/commit/0cf06025a3eaa5448ec4de7fdb3b3f9e3028ce9c))
* **core,cli:** add cmo-review CLI commands and queue pagination (SOKD-832) ([#9754](https://github.com/masumi-network/sokosumi/issues/9754)) ([7b40184](https://github.com/masumi-network/sokosumi/commit/7b4018467307b72ecb46bfcdfa38563b18288c6f))
* **core:** add direct CMO MCP tools for posts, media, ads and newsletters ([#9772](https://github.com/masumi-network/sokosumi/issues/9772)) ([ef65224](https://github.com/masumi-network/sokosumi/commit/ef652244f0c3c7026a5ebeee3c3759e3d4a47691))
* **core:** let the owner settle an MCP write whose outcome is unknown ([#9858](https://github.com/masumi-network/sokosumi/issues/9858)) ([eb50dc1](https://github.com/masumi-network/sokosumi/commit/eb50dc104d4da43a17e1813198d5810f675ba596))


### Bug Fixes

* **cli:** harden sign-in, sign-out and host selection ([#10041](https://github.com/masumi-network/sokosumi/issues/10041)) ([d710e2a](https://github.com/masumi-network/sokosumi/commit/d710e2a7e1612e4e554f7cde392181165236c6b5))
* **cmo:** mix the commercial into the month and space posts across the day ([#9980](https://github.com/masumi-network/sokosumi/issues/9980)) ([fc896eb](https://github.com/masumi-network/sokosumi/commit/fc896ebae02ce7c69367a1908dee29976c043a63))

## [2.4.1](https://github.com/masumi-network/sokosumi/compare/cli-v2.4.0...cli-v2.4.1) (2026-12-17)


### Bug Fixes

* **cli:** allow --agent on coworkers setup ([#9684](https://github.com/masumi-network/sokosumi/issues/9684)) ([041571a](https://github.com/masumi-network/sokosumi/commit/041571acb9f20543ea67d004e691eca4f10f57d1))

## [2.4.0](https://github.com/masumi-network/sokosumi/compare/cli-v2.3.0...cli-v2.4.0) (2026-12-17)


### Features

* **cli:** let local chat Coworkers answer with Claude Code ([#9662](https://github.com/masumi-network/sokosumi/issues/9662)) ([d1c6824](https://github.com/masumi-network/sokosumi/commit/d1c682481ba6ff41955f79ef48b24b431a86a81d))

## [2.3.0](https://github.com/masumi-network/sokosumi/compare/cli-v2.2.1...cli-v2.3.0) (2026-12-16)


### Features

* **cli:** add --label and --remove-label to tasks create, update and list ([#9620](https://github.com/masumi-network/sokosumi/issues/9620)) ([f6bb931](https://github.com/masumi-network/sokosumi/commit/f6bb9316671817a456fb2dd112c378391416484b))
* **cli:** add tasks wait, which blocks until a Task changes or a human answers ([#9621](https://github.com/masumi-network/sokosumi/issues/9621)) ([574624e](https://github.com/masumi-network/sokosumi/commit/574624e4694f6952c92e08eb4653fb24c9019e91))
* **cli:** hire x402 agents and list every agent page ([#9272](https://github.com/masumi-network/sokosumi/issues/9272)) ([060f449](https://github.com/masumi-network/sokosumi/commit/060f449a0aeca4301e71f0131d73aa344787a8a2))
* **cli:** set up a local chat Coworker in one command with coworkers setup ([#9654](https://github.com/masumi-network/sokosumi/issues/9654)) ([156d210](https://github.com/masumi-network/sokosumi/commit/156d210beb11eba678a9cba80df04680051c8258))
* **cmo:** add weekly commercial drafts and upgrade short video editing ([#9489](https://github.com/masumi-network/sokosumi/issues/9489)) ([8bce013](https://github.com/masumi-network/sokosumi/commit/8bce0135102c640fa55f3e7cf9a3f79d09c4d67a))
* **cmo:** add weekly Google Ads tuning and turnkey Meta Ads setup ([#9509](https://github.com/masumi-network/sokosumi/issues/9509)) ([2d02839](https://github.com/masumi-network/sokosumi/commit/2d028399e790fd54e6867667ffe21962a7bd276f))
* **core:** store connected calendars behind a 15-minute sync ([#9596](https://github.com/masumi-network/sokosumi/issues/9596)) ([8d62302](https://github.com/masumi-network/sokosumi/commit/8d6230238165f178359b7e387b986afd88126606))
* **coworkers:** answer Room mentions from a local ACP runtime ([#9641](https://github.com/masumi-network/sokosumi/issues/9641)) ([6ff28be](https://github.com/masumi-network/sokosumi/commit/6ff28be58a6343c14c4001c10dbd6a1d4a8497ba))
* **coworkers:** let any Vendor admin bring their own agent as a chat Coworker ([#9650](https://github.com/masumi-network/sokosumi/issues/9650)) ([4169502](https://github.com/masumi-network/sokosumi/commit/41695024e8cff6b3f1a8e151683f6c38b23218b0))
* **search:** find your Calendar events in Search ([#9147](https://github.com/masumi-network/sokosumi/issues/9147)) ([670b4b6](https://github.com/masumi-network/sokosumi/commit/670b4b6ae14c1c833928fb4fab26726616a2cf3b))
* **tasks:** show the calling agent alongside the event author ([#9622](https://github.com/masumi-network/sokosumi/issues/9622)) ([8900b4a](https://github.com/masumi-network/sokosumi/commit/8900b4a1ca871dbe441657a85666f25ada1c4372))
* **uploads:** allow HTML and source files stored safely as plain text ([#9385](https://github.com/masumi-network/sokosumi/issues/9385)) ([d6254f4](https://github.com/masumi-network/sokosumi/commit/d6254f4806b1c6e060176c9aceec76572e1ea71f))


### Bug Fixes

* **core:** refund x402 Jobs whose payment was never settled ([#9309](https://github.com/masumi-network/sokosumi/issues/9309)) ([0f2ed46](https://github.com/masumi-network/sokosumi/commit/0f2ed4685da945ee1e86c0ca90dcd4753e4a75a8))


### Performance

* **calendar:** read the month in one Core request ([#9116](https://github.com/masumi-network/sokosumi/issues/9116)) ([283df38](https://github.com/masumi-network/sokosumi/commit/283df38ede90625a5c19ab53cde0d49198d75608))

## [2.2.1](https://github.com/masumi-network/sokosumi/compare/cli-v2.2.0...cli-v2.2.1) (2026-12-02)


### Bug Fixes

* **cli:** publish CLI releases to npm directly again (SOKD-571) ([#8926](https://github.com/masumi-network/sokosumi/issues/8926)) ([07b14e4](https://github.com/masumi-network/sokosumi/commit/07b14e46d7035a0035c5842a90dec4cee81e53a3))

## [2.2.0](https://github.com/masumi-network/sokosumi/compare/cli-v2.1.0...cli-v2.2.0) (2026-12-02)


### Features

* **calendar:** one calendar with layers, a Team view and connected Google and Outlook calendars ([#8795](https://github.com/masumi-network/sokosumi/issues/8795)) ([33c00e6](https://github.com/masumi-network/sokosumi/commit/33c00e686133b93b826d03b6d8fee7872285813a))
* **cli:** sokosumi status opens the status screen, or prints it for agents (SOKD-574) ([#8865](https://github.com/masumi-network/sokosumi/issues/8865)) ([2c10ceb](https://github.com/masumi-network/sokosumi/commit/2c10ceb70add8ee13ea63a53e1ca6777764e0319))

## [2.1.0](https://github.com/masumi-network/sokosumi/compare/cli-v2.0.0...cli-v2.1.0) (2026-12-01)


### Features

* **cli:** readable help and sokosumi skills install (SOKD-574) ([#8856](https://github.com/masumi-network/sokosumi/issues/8856)) ([2f6a6e8](https://github.com/masumi-network/sokosumi/commit/2f6a6e84e64b7bb7d864b131dc9b11278e09b008))

## [2.0.0](https://github.com/masumi-network/sokosumi/compare/cli-v1.1.0...cli-v2.0.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* **cli:** 2.0.0 changes four things that scripts written for 1.x may rely on (details under "Upgrading from 1.x" in apps/cli/README.md). `workspaces list` lists every Workspace, the personal one included, with rows `workspaceId, kind, name, organizationId, slug, role, preferred` (`createdAt` and `logo` are gone; `organizations list me` has the old list). `coworkers me` is removed: use `runtime me --coworker-id ID`. Node.js 26 is required. `coworkers api-key --name` is an error (use `--api-key-name`), and `runtime receipt` needs `--coworker-id` (use `tasks receipt` to read as yourself).

### Features

* **cli:** name the Network of a request from SOKOSUMI_NETWORK ([#8767](https://github.com/masumi-network/sokosumi/issues/8767)) ([05ce5ff](https://github.com/masumi-network/sokosumi/commit/05ce5ff4912004391ca6665e5d65d1b99088939f))
* **cli:** release the CLI through Release Please, attach each release's tarball to GitHub from CI, and update install.sh installs from GitHub (SOKD-571) ([c3d3bf4](https://github.com/masumi-network/sokosumi/commit/c3d3bf47cde08c29e376a8d352b8eae10dbd7bc2))
* **cli:** update notice, sokosumi update and opt-in auto-update (SOKD-557) ([#8746](https://github.com/masumi-network/sokosumi/issues/8746)) ([dd4037d](https://github.com/masumi-network/sokosumi/commit/dd4037d438a7dae0313c508fa7d5180ef460e0e1))
* **cmo-mcp:** add Trend Radar, Competitors, SEO, billing portal, and Phase 2 SEP-2640 skills ([#8827](https://github.com/masumi-network/sokosumi/issues/8827)) ([07e6a9d](https://github.com/masumi-network/sokosumi/commit/07e6a9d66fdca4d22a7bbb3d5c129eec7373e590))
* **cmo:** add Trend Radar API routes, CLI and MCP parity, and opt-in Cuso integration ([#8805](https://github.com/masumi-network/sokosumi/issues/8805)) ([4fb84d7](https://github.com/masumi-network/sokosumi/commit/4fb84d7a2068ab218a113cca266d2755c99511ac))
* **company:** add the Company tab with profile, team, holidays and fundraising round ([#8727](https://github.com/masumi-network/sokosumi/issues/8727)) ([8309f36](https://github.com/masumi-network/sokosumi/commit/8309f368b0a2f58faee2a920ac7963bb2d6cc2af))
* **contacts:** recognize teammates and show who follows whom on X ([#7255](https://github.com/masumi-network/sokosumi/issues/7255)) ([34f02e5](https://github.com/masumi-network/sokosumi/commit/34f02e5c4effd8124d9c36dd564b00851f48eec0))
* **core:** add dedicated CMO.xyz MCP server with Polar-first registration and SEP-2640 skills ([#8679](https://github.com/masumi-network/sokosumi/issues/8679)) ([15a51c6](https://github.com/masumi-network/sokosumi/commit/15a51c6b40e84dc69dab443e15e48fd4253c217d))
* **core:** select Masumi clients from the request Network ([#8567](https://github.com/masumi-network/sokosumi/issues/8567)) ([fd0465f](https://github.com/masumi-network/sokosumi/commit/fd0465f877c45214037f239d2aae7a1c24237e13))
* **drive:** turn a recording in Files into a transcript ([#8661](https://github.com/masumi-network/sokosumi/issues/8661)) ([9972c2e](https://github.com/masumi-network/sokosumi/commit/9972c2e10a743cc186078e288571cbab953886b5))
* **mcp:** upload chat images through a one-use upload URL ([#8745](https://github.com/masumi-network/sokosumi/issues/8745)) ([257be69](https://github.com/masumi-network/sokosumi/commit/257be69f7040130037d5d7eeb0253429be6bf9ce))
* **projects:** start a Project's brand from the organization's DESIGN.md ([#8429](https://github.com/masumi-network/sokosumi/issues/8429)) ([500fe8f](https://github.com/masumi-network/sokosumi/commit/500fe8f0a315759ced0f5b56649efa2b709e09cc))
* **seo:** crawl the next 500 pages from the site crawl view ([#8551](https://github.com/masumi-network/sokosumi/issues/8551)) ([3da7191](https://github.com/masumi-network/sokosumi/commit/3da71918771980071dc419afe70b1fbd53d3ae21))
* **seo:** show audit strategy and review recommendations ([#8733](https://github.com/masumi-network/sokosumi/issues/8733)) ([032e199](https://github.com/masumi-network/sokosumi/commit/032e199d946209aa2c9e2a9cfd9876d4f943a381))
* **seo:** simplify audit choices and add paid Light audits ([#8684](https://github.com/masumi-network/sokosumi/issues/8684)) ([4d20a94](https://github.com/masumi-network/sokosumi/commit/4d20a94be61837e4e571d94c2386f0c9510e4fba))
* **studio:** add reference images to the brand kit ([#8464](https://github.com/masumi-network/sokosumi/issues/8464)) ([b3f812d](https://github.com/masumi-network/sokosumi/commit/b3f812d696425ae84faf1337e433b5cdc1bb382d))


### Bug Fixes

* **cli:** add tasks receipt and coworkers get, print body fields in command help (SOKD-467, SOKD-474, SOKD-479) ([#8397](https://github.com/masumi-network/sokosumi/issues/8397)) ([78933fa](https://github.com/masumi-network/sokosumi/commit/78933fa53c8fd4000f7ef1257708aa8b3f5dd0cc))
* **cli:** remember the client id for a custom --api-url session (SOKD-461) ([#8467](https://github.com/masumi-network/sokosumi/issues/8467)) ([f4f6a54](https://github.com/masumi-network/sokosumi/commit/f4f6a54c115874ac4b17c34286fe21de41391766))
* **cli:** run the Coworker-key routes on the runtime path (SOKD-478) ([#8394](https://github.com/masumi-network/sokosumi/issues/8394)) ([58beaa0](https://github.com/masumi-network/sokosumi/commit/58beaa02ea63732c29c2088d2600bdc24dce2536))
* **cli:** show an agent's input schema without hiring (SOKD-466) ([#8361](https://github.com/masumi-network/sokosumi/issues/8361)) ([01b7d41](https://github.com/masumi-network/sokosumi/commit/01b7d41c28805ccabacd387d6da91ee729567c98))
* **cli:** show Task due date and parent, and workspace ids (SOKD-468, SOKD-469) ([#8380](https://github.com/masumi-network/sokosumi/issues/8380)) ([c3406d7](https://github.com/masumi-network/sokosumi/commit/c3406d706245aac903a579384a386f24dcb2f955))
* **cli:** skip keychain reads when an env token is set ([#8367](https://github.com/masumi-network/sokosumi/issues/8367)) ([738c2f4](https://github.com/masumi-network/sokosumi/commit/738c2f41cf0f872cbf84da3a4a644a2e30a88813))
* **cli:** users file-upload sends the file (SOKD-470) ([#8391](https://github.com/masumi-network/sokosumi/issues/8391)) ([3e1184d](https://github.com/masumi-network/sokosumi/commit/3e1184d69a513fa4bc1edbb29c4534302f5bd60f))
* **core:** sync Jobs and credit refunds on their Network ([#8663](https://github.com/masumi-network/sokosumi/issues/8663)) ([9e5cd5c](https://github.com/masumi-network/sokosumi/commit/9e5cd5ce27c132c76126d8db366a2e24b1408c7c))
* **evals:** weight cases equally, keep errors and stale weeks out of comparisons ([#8273](https://github.com/masumi-network/sokosumi/issues/8273)) ([13b528f](https://github.com/masumi-network/sokosumi/commit/13b528fb10698655f80f9dfccd1c3fbe2fb7ec78))
