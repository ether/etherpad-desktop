# @etherpad/mobile

Capacitor-based mobile shell for Etherpad (Android-first, iOS-ready).

The Vite-built React app wraps `@etherpad/shell` and is hosted inside a Capacitor WebView. The seam between shell and runtime is the `Platform` interface, implemented here by `createCapacitorPlatform()` in `src/platform/capacitor.ts`.

## Develop in a desktop browser

```bash
pnpm --filter @etherpad/mobile dev
```

Opens `http://localhost:5173/` with the shell mounted on the stub Platform. The empty-state `AddWorkspaceDialog` should appear on first paint.

## Build the static bundle

```bash
pnpm --filter @etherpad/mobile build
```

Output lands in `packages/mobile/dist/`. Capacitor copies that into the Android WebView at `cap sync` time.

## Android

Requires JDK 21 (Capacitor 8's Android libraries target Java 21) and the Android SDK (`platform-tools`, `build-tools;36.0.0`, `platforms;android-36`).

```bash
pnpm --filter @etherpad/mobile cap:sync       # vite build + cap sync
pnpm --filter @etherpad/mobile android:open   # open in Android Studio
pnpm --filter @etherpad/mobile android:run    # build + sync + run on attached device/emulator
```

## Download the APK

Every [GitHub release](https://github.com/ether/etherpad-desktop/releases) has a signed `Etherpad-Mobile-<version>.apk` and its `.sha256` checksum. The release workflow (`.github/workflows/release.yml`, job `release-android`) builds it from this package with `assembleRelease`. The app is not on Google Play, so you install the APK yourself.

The APK is signed with the Etherpad release key, which is self-signed (no paid signing). To check a download before installing it:

```bash
sha256sum -c Etherpad-Mobile-<version>.apk.sha256
apksigner verify --print-certs Etherpad-Mobile-<version>.apk
```

The certificate must be `CN=Etherpad, O=The Etherpad Foundation` with this SHA-256 fingerprint:

```
76:4D:4F:F8:19:49:84:A5:F8:9A:01:45:F1:7E:53:86:FB:2E:BB:E2:12:00:C3:C3:15:B2:90:98:61:86:6B:29
```

When you open the APK, Android asks you to allow installs from that source (your browser or file manager). Allow it for that app, install, and you can turn the setting off again. Later releases install over the top as updates because they are signed with the same key. An APK built and signed by anyone else (a local build, a fork) cannot update this one; uninstall first.

### Release signing (maintainers)

The keystore lives in the repo secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`, with an offline backup held by the maintainers. It is never committed. If the key is lost, new APKs cannot update existing installs. The `versionCode` comes from the tag: `major * 1000000 + minor * 1000 + patch`. CI builds a debug APK on every PR (job `android` in `ci.yml`).

## What works in this state

- Shell boots inside the WebView (or browser) via `createCapacitorPlatform()` (stub).
- Empty state renders the non-dismissable `AddWorkspaceDialog`.
- All write IPC reject with `[mobile/Phase 3] <op> not implemented yet` — by design, Phase 4 wires real persistence.
