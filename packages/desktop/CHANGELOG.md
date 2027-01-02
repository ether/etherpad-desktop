# Changelog

## [0.5.1](https://github.com/ether/etherpad-desktop/compare/v0.5.0...v0.5.1) (2027-01-02)


### Bug Fixes

* **build:** verify the bundled Etherpad tarball before installing it ([#203](https://github.com/ether/etherpad-desktop/issues/203)) ([9e881b2](https://github.com/ether/etherpad-desktop/commit/9e881b235b0ead1c2675f9db38fdd77aa605f6d2))
* **desktop:** ask before a pad uses the camera or microphone ([#207](https://github.com/ether/etherpad-desktop/issues/207)) ([16d122d](https://github.com/ether/etherpad-desktop/commit/16d122de0240f24c6c47ee754911b62078c95405))
* **desktop:** handle new windows and navigation in pad views ([#201](https://github.com/ether/etherpad-desktop/issues/201)) ([4e371cc](https://github.com/ether/etherpad-desktop/commit/4e371cc8f390ef764d443bd46842ca8458f9deea))
* **desktop:** keep local app data owner-only and out of logs ([#204](https://github.com/ether/etherpad-desktop/issues/204)) ([116720d](https://github.com/ether/etherpad-desktop/commit/116720da054df7d81a87ec5973cd6d1317474387))
* **desktop:** keep the app API out of pad views ([#200](https://github.com/ether/etherpad-desktop/issues/200)) ([8763696](https://github.com/ether/etherpad-desktop/commit/87636963c9173f5dada565ff58beaa6a296a3965))

## [0.5.0](https://github.com/ether/etherpad-desktop/compare/v0.4.7...v0.5.0) (2026-12-31)


### Features

* **android:** ship the signed Android APK with each release ([#198](https://github.com/ether/etherpad-desktop/issues/198)) ([005a4e3](https://github.com/ether/etherpad-desktop/commit/005a4e3372fa6430348e7678389d9a1e84aa0831))

## [0.4.7](https://github.com/ether/etherpad-desktop/compare/v0.4.6...v0.4.7) (2026-12-29)


### Bug Fixes

* **desktop:** load electron-updater's autoUpdater from the CJS default export ([#191](https://github.com/ether/etherpad-desktop/issues/191)) ([930943e](https://github.com/ether/etherpad-desktop/commit/930943e91671ece0855f250bf6353dad82e7685b)), refs [#97](https://github.com/ether/etherpad-desktop/issues/97)
* **desktop:** reopen embedded pad tabs after a relaunch ([#193](https://github.com/ether/etherpad-desktop/issues/193)) ([2eccf8f](https://github.com/ether/etherpad-desktop/commit/2eccf8f97de57481d0a42ecae2ca8586133ad8f0))
* **desktop:** run the embedded Etherpad from a writable copy under userData ([#189](https://github.com/ether/etherpad-desktop/issues/189)) ([65a78a8](https://github.com/ether/etherpad-desktop/commit/65a78a8b1f2c9298a9199383c358eaec1873f5e7))
* **release:** drop dangling workspace links before packaging ([#190](https://github.com/ether/etherpad-desktop/issues/190)) ([c6f4925](https://github.com/ether/etherpad-desktop/commit/c6f49250f8a56af3d4b95d98ab06540da5c9cbc3))

## [0.4.6](https://github.com/ether/etherpad-desktop/compare/v0.4.5...v0.4.6) (2026-12-29)


### Bug Fixes

* **release:** install bundled Etherpad with core's pinned pnpm ([#187](https://github.com/ether/etherpad-desktop/issues/187)) ([f660199](https://github.com/ether/etherpad-desktop/commit/f6601997a185f8f8399b9a3e2c88f0f7a56537be))

## [0.4.5](https://github.com/ether/etherpad-desktop/compare/v0.4.4...v0.4.5) (2026-12-28)


### Bug Fixes

* **deps:** bump bundled Etherpad to v3.5.0 ([#184](https://github.com/ether/etherpad-desktop/issues/184)) ([9845efb](https://github.com/ether/etherpad-desktop/commit/9845efbde18be449b29fd84645624e1e818cc128))

## [0.4.4](https://github.com/ether/etherpad-desktop/compare/v0.4.3...v0.4.4) (2026-05-12)


### Bug Fixes

* **release:** use pnpm hoisted node-linker for etherpad bundle (Windows) ([#54](https://github.com/ether/etherpad-desktop/issues/54)) ([39a96be](https://github.com/ether/etherpad-desktop/commit/39a96bee99835284038c8805d9c63a06c97106d7))

## [0.4.3](https://github.com/ether/etherpad-desktop/compare/v0.4.2...v0.4.3) (2026-05-12)


### Bug Fixes

* **release:** exclude etherpad/bin/ from extraResources to unbreak Win ([#51](https://github.com/ether/etherpad-desktop/issues/51)) ([eb55314](https://github.com/ether/etherpad-desktop/commit/eb553149a62836734f0a142d396e0e45ab7d970e))

## [0.4.2](https://github.com/ether/etherpad-desktop/compare/v0.4.1...v0.4.2) (2026-05-12)


### Bug Fixes

* **release:** override package name via extraMetadata for build templates ([#49](https://github.com/ether/etherpad-desktop/issues/49)) ([6216aed](https://github.com/ether/etherpad-desktop/commit/6216aed5381cc3120b269964692a6e5d2e2bf738))

## [0.4.1](https://github.com/ether/etherpad-desktop/compare/v0.4.0...v0.4.1) (2026-05-12)


### Bug Fixes

* **release:** unbreak Linux deb + Snap + Windows builds post-monorepo ([#47](https://github.com/ether/etherpad-desktop/issues/47)) ([599520c](https://github.com/ether/etherpad-desktop/commit/599520c6e812baf56d027aff9bfd73f41c446687))

## [0.4.0](https://github.com/ether/etherpad-desktop/compare/v0.3.2...v0.4.0) (2026-05-12)


### Features

* **embedded-server:** switch from npx to bundled Etherpad source ([#38](https://github.com/ether/etherpad-desktop/issues/38)) ([3c13426](https://github.com/ether/etherpad-desktop/commit/3c13426c1bfde6620212bc861c14b5fb6c3ffb7c))
* **mobile:** persist + restore open tabs, fix language change + flaky relaunch test ([#42](https://github.com/ether/etherpad-desktop/issues/42)) ([51d392a](https://github.com/ether/etherpad-desktop/commit/51d392ae8f10bbbc3dca88efaa02c4820b410253))

## [0.3.2](https://github.com/ether/etherpad-desktop/compare/v0.3.1...v0.3.2) (2026-05-05)


### Bug Fixes

* **snap:** release to edge+stable in one upload ([#20](https://github.com/ether/etherpad-desktop/issues/20)) ([6c6511a](https://github.com/ether/etherpad-desktop/commit/6c6511a0b2bbbfc825b8e3a895b55afb2b5d6315))

## [0.3.1](https://github.com/ether/etherpad-desktop/compare/v0.3.0...v0.3.1) (2026-05-05)


### Bug Fixes

* **snap:** remove duplicate + invalid plug entries ([#15](https://github.com/ether/etherpad-desktop/issues/15)) ([08f92be](https://github.com/ether/etherpad-desktop/commit/08f92be9cc6cc6035d8fdd4ee2d4bc578ecb15bc))

## [0.3.0](https://github.com/ether/etherpad-desktop/compare/v0.2.1...v0.3.0) (2026-05-05)


### Features

* **macos:** add macOS build target — DMG (arm64 + x64) for v0 beta ([a7e88aa](https://github.com/ether/etherpad-desktop/commit/a7e88aa30898cbb9ee5ff4a62c99dd95c4126739))

## [0.2.1](https://github.com/ether/etherpad-desktop/compare/v0.2.0...v0.2.1) (2026-05-05)


### Bug Fixes

* **release:** scope snap to snap-publish.yml + don't double-publish ([#11](https://github.com/ether/etherpad-desktop/issues/11)) ([b1a90ba](https://github.com/ether/etherpad-desktop/commit/b1a90baf989a7e34a1574f9d354b1ddb49276d77))

## [0.2.0](https://github.com/ether/etherpad-desktop/compare/v0.1.0...v0.2.0) (2026-05-05)


### Features

* **a11y, i18n:** focus trap, html lang reactivity, translate aria-labels ([13cd546](https://github.com/ether/etherpad-desktop/commit/13cd5469cc8044c095191274263729f44a98ea29))
* **a11y:** tooltip titles on buttons across rail, sidebar, tabs, dialogs ([b137e1f](https://github.com/ether/etherpad-desktop/commit/b137e1f4ae6a93545f81c0a87a388ca044bfcf55))
* **ci:** release-please for auto bumps + unstick E2E in CI ([11fa2c2](https://github.com/ether/etherpad-desktop/commit/11fa2c221f2678f1682c9e6ecf755728b6ac98b0))
* **i18n:** user-facing strings say "Pad" not "Tab" ([abc40e5](https://github.com/ether/etherpad-desktop/commit/abc40e5c5900c2159cf47a4a7f15ffa1814963cf))
* **main:** embedded Etherpad server controller ([ce49d9a](https://github.com/ether/etherpad-desktop/commit/ce49d9aeb1f25fbe1751ad99167f3505796e0054))
* **main:** permission handler — allow media/clipboard, deny others ([805a550](https://github.com/ether/etherpad-desktop/commit/805a550430a6470d94b8edd55f9bb4741a5c1915))
* **main:** wire embedded server into lifecycle + workspace.add ([1f1e18a](https://github.com/ether/etherpad-desktop/commit/1f1e18ab18dd64213564d43d448c2791ae759c64))
* **menu:** File &gt; New Etherpad Server… opens AddWorkspaceDialog ([e44c10a](https://github.com/ether/etherpad-desktop/commit/e44c10ac573f7bc0e62aa7467904af12856291ea))
* **menu:** grey out menu items when their action is N/A ([7509da3](https://github.com/ether/etherpad-desktop/commit/7509da325e02c2b1025cb41792319705222677e6))
* **open-by-url:** paste any pad URL → adds instance + opens pad ([7e47c79](https://github.com/ether/etherpad-desktop/commit/7e47c792a385986b9efb66e1ba4dd33d0a0e80e3))
* **quick-switcher:** index pad content for cross-workspace search ([44877a2](https://github.com/ether/etherpad-desktop/commit/44877a231a7c929adacac55129dfd68b2732e0cb))
* **quick-switcher:** typo-tolerant pad content/name match ([e4fecba](https://github.com/ether/etherpad-desktop/commit/e4fecbab9a9d46f55cc2c3dc2af9f2f12482db41))
* **rail:** collapse/expand toggle for focused writing mode ([f7088ed](https://github.com/ether/etherpad-desktop/commit/f7088ed5d0a43f047b175bbe1f9ff3c34a1cd7c5))
* **renderer:** AddWorkspaceDialog 'Use a local server' option ([85fd26e](https://github.com/ether/etherpad-desktop/commit/85fd26e50a5bcf77b97b50de1dc681911dd87294))
* **renderer:** Ctrl+K quick switcher across workspaces and pads ([7e831d1](https://github.com/ether/etherpad-desktop/commit/7e831d18795c34f8e829a05038d9043da48ec339))
* **settings:** edit workspace serverUrl in-place ([7864ee7](https://github.com/ether/etherpad-desktop/commit/7864ee773b418559a2b17df5066521563df283e1))
* **settings:** global userName — prefills workspace name + pad author ([c501198](https://github.com/ether/etherpad-desktop/commit/c501198cb42cf7df0e4904db0b4787c8142a451d))
* **settings:** light/dark/auto theme override ([9581891](https://github.com/ether/etherpad-desktop/commit/95818913ae573f1234801e2f9478629a2a7d6b67))
* **settings:** minimize-to-tray now defaults to true ([9f6d57a](https://github.com/ether/etherpad-desktop/commit/9f6d57a0b00cd26655579f618da49d548057457d))
* **settings:** per-workspace name + colour editing ([009fb2f](https://github.com/ether/etherpad-desktop/commit/009fb2f6dfea746c88f65bbb3351fc736c302c14))
* **shared:** add Workspace.kind discriminator ([55c5e26](https://github.com/ether/etherpad-desktop/commit/55c5e264e089a6e1899709989481ddaca5e697dd))
* **shortcuts:** Ctrl/Cmd+1..9 fast-switch to the Nth pad ([f22b007](https://github.com/ether/etherpad-desktop/commit/f22b0077a1a256c109707774f7ba2e8fe9c384ad))
* **sidebar:** replace per-workspace filter with global search affordance ([30c51c5](https://github.com/ether/etherpad-desktop/commit/30c51c56f47daaca732857f1496a6173c07cdf7f))
* **tray:** black-and-white silhouette icon for the tray ([912fb94](https://github.com/ether/etherpad-desktop/commit/912fb948d6f8ceb0297dadfef10a98aa48879675))
* **tray:** switch to filled-Etherpad-icon source for B&W silhouette ([f1ed2b3](https://github.com/ether/etherpad-desktop/commit/f1ed2b37a92c568f1acf29f5a29e8ce216d27fd4))
* **ui:** hard reload pad + tray-icon padding fix + README terminology pass ([db02815](https://github.com/ether/etherpad-desktop/commit/db0281571b0eac3562fcfb87a8d380ca96cb21c0))
* **updater:** wire electron-updater for AppImage / .deb ([9a3fdea](https://github.com/ether/etherpad-desktop/commit/9a3fdea612feec754374847798667d89862e062a))
* v0 Etherpad Desktop — Linux + Windows MVP ([2f211ab](https://github.com/ether/etherpad-desktop/commit/2f211ab7b0ddd5a4a1e302d1415e3744e39a3007))
* **windows:** add Windows build target alongside Linux for v0 beta ([b225597](https://github.com/ether/etherpad-desktop/commit/b225597f45788d0e2c08fdeeb5677f32ea0ea432))


### Bug Fixes

* **e2e:** bump Etherpad fixture readiness timeout to 4m ([7d5c0f8](https://github.com/ether/etherpad-desktop/commit/7d5c0f8b82640459a7b1045a9688673fc1c09771))
* **e2e:** skip shell.openPath under E2E so headless CI doesn't hang ([da43266](https://github.com/ether/etherpad-desktop/commit/da4326661abf92de1e66f7b151759cd1b17bc699))
* **e2e:** swap real-Etherpad fixture for an in-process mock + close-pad rename ([b08bde3](https://github.com/ether/etherpad-desktop/commit/b08bde3a9a65bd5982ab1011a60fbbbcba33a2d6))
* **embedded:** surface startup failures and gate the toggle ([cf8cc1e](https://github.com/ether/etherpad-desktop/commit/cf8cc1ea0e9c761ed2192f5bbb7c2e0ea37e5998))
* **focus:** move keyboard focus into the newly-active pad view ([b18b7b1](https://github.com/ether/etherpad-desktop/commit/b18b7b1a29fc334ba740b3d6e9f9e260e404d2ef))
* hide rail+sidebar wrappers in collapsed mode + Alt+1..9 binding ([07d9400](https://github.com/ether/etherpad-desktop/commit/07d940013e5be99455cbf9b9c7aab3e7296551fd))
* **input:** fast-switch + context-menu work when focus is in a pad view ([13b48e4](https://github.com/ether/etherpad-desktop/commit/13b48e4eaef530ebd2b8c875fd944ef72f633cdd))
* **lifecycle:** forward ?lang= and ?userName= to restored pad tabs ([a084fd1](https://github.com/ether/etherpad-desktop/commit/a084fd1c3cfb21440c28c595b6f7b17499c0748e))
* **lint:** remove useless escapes in token-split regex ([a1e4ef7](https://github.com/ether/etherpad-desktop/commit/a1e4ef7dec0994d00df3e9d9c1e190a0aba5675f))
* **main:** explicit .js extension on electron-log/main import ([0b467ce](https://github.com/ether/etherpad-desktop/commit/0b467ce5f6303fbe8dee58a81895160b8f3e5f06))
* **menu:** File &gt; Close Tab closes the active tab, not the app ([f17af8e](https://github.com/ether/etherpad-desktop/commit/f17af8ebd3c264cd7721e15310c087dc3bf4ad5f))
* **permissions:** add check + device handlers so ep_webrtc actually works ([afb4271](https://github.com/ether/etherpad-desktop/commit/afb4271b3bc0389a238b6ca1166ced5bef5af93d))
* **pnpm:** allow electron + esbuild postinstall scripts ([a744251](https://github.com/ether/etherpad-desktop/commit/a744251db95212714e315cea8e94fc69483e2e5a))
* **preload:** split channel names off from zod schemas ([a00cf7c](https://github.com/ether/etherpad-desktop/commit/a00cf7c381c15cc38ec60866199cdf626d708cc5))
* **renderer:** add 'unsafe-inline' to script-src CSP ([be9e1cc](https://github.com/ether/etherpad-desktop/commit/be9e1cc2db2b0ca81a8a38beee82598e2114e0bd))
* **renderer:** all dialogs dismiss on Escape and overlay-click ([c130dc0](https://github.com/ether/etherpad-desktop/commit/c130dc06ada90faf0b6d821902fecd83701eb345))
* **renderer:** label and input now have breathing room in dialogs ([30b8c41](https://github.com/ether/etherpad-desktop/commit/30b8c414c3abc4828b8fadde140431fc85b1b10f))
* **renderer:** rail uses scrollable icon list with fixed-bottom cog + search ([a888eed](https://github.com/ether/etherpad-desktop/commit/a888eed02844f9b889b27a1d3d300ae000035879))
* **settings:** apply accentColor as a CSS custom property override ([453b2bc](https://github.com/ether/etherpad-desktop/commit/453b2bc2dc15a1869c1f544333a91d9a77f6f012))
* **state:** bundle padHistory in getInitial so sidebar renders on first launch ([7050061](https://github.com/ether/etherpad-desktop/commit/705006120464e3b1c698fb70d548ba1368c0af71))
* **tabs:** coalesce concurrent open() calls so rapid clicks don't duplicate ([c3a72a5](https://github.com/ether/etherpad-desktop/commit/c3a72a567c1b8e30caa7e23e2cdbff67b397a2bf))
* **test:** catch up stale e2e selectors after the workspace→instance rename ([6b31531](https://github.com/ether/etherpad-desktop/commit/6b315317e3ce44407a1677a737b794c7cb20cda4))
* **tray:** white silhouette, larger canvas, fill the icon ([cd0c922](https://github.com/ether/etherpad-desktop/commit/cd0c922a96ac7a926ced0c9cd51ebdef5ffab9e6))
* **ua:** strip Electron tokens from pad UA so ep_webrtc enables A/V chat ([55bcdee](https://github.com/ether/etherpad-desktop/commit/55bcdee3e39f6bdf289725fb1b4d0231e310480a))
* **ui:** collapse handle moves to sidebar/pad boundary, hides both rail+sidebar ([ceeafcd](https://github.com/ether/etherpad-desktop/commit/ceeafcdecd365a517985b21999aae838d13f8908))
* **ui:** make collapse handle clearly visible inside the sidebar ([3576ba9](https://github.com/ether/etherpad-desktop/commit/3576ba9e82b7bf7332d8e1f40d3bd3c8e84d3a9d))
* **ui:** paint collapsed gutter, scroll dialog when window is small, ([387bf0f](https://github.com/ether/etherpad-desktop/commit/387bf0f83f45fb1abc18f52fddf5a2cc745f7490))
* **ui:** remove the embedded-server toggle from AddWorkspace dialog ([b8b0048](https://github.com/ether/etherpad-desktop/commit/b8b004850df4e1d5191e6cb2677cddb177be3391))
* **ui:** reposition rail handle and restyle sidebar action buttons ([4dc773e](https://github.com/ether/etherpad-desktop/commit/4dc773e809d6f1dbd7c87a557f7c691936796053))
* **window:** re-layout pad views when the rail collapses ([75b5136](https://github.com/ether/etherpad-desktop/commit/75b5136acc41377a69fc6e0e5a0679b9187eca81))
* **window:** reserve a left gutter when collapsed so the expand handle stays clickable ([ad38f34](https://github.com/ether/etherpad-desktop/commit/ad38f34163902a6c26f65b4509f2921fb4287adf))
