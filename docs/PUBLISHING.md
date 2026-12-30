# Release and publishing

## Prepare a release

1. Start from a reviewed, tested commit on `main`. Update root `package.json`, root `package-lock.json`, `desktop/package.json`, `desktop/package-lock.json`, and `CHANGELOG.md` together to the same semantic version (for example `0.3.0`).
2. Run extension verification:
   - `npm ci`
   - `npm audit --audit-level=high`
   - `npm test`
   - `npm run package`
   - `npm run test:vsix`
   - `npm run test:webview`
   - `npm run test:integration -- --packaged`
   - `npm run benchmark`
3. On Windows x64, run standalone desktop verification:
   - `npm ci --prefix desktop`
   - `npm test --prefix desktop`
   - `npm run build:nsis --prefix desktop`
   - `npm run test:packaged --prefix desktop`
4. Run the GitHub **Package release** workflow on `main` (`workflow_dispatch`) for a packaging dry run, and inspect the uploaded VSIX, Windows installer, and (when configured) Store AppX artifacts.
5. Push an annotated or lightweight tag `v<VERSION>` pointing to the approved merged commit on `main`. Never create a production tag from an unmerged feature branch, and never move or overwrite an existing published tag.

## GitHub Release assets

The **Package release** workflow runs the full cross-platform CI matrix (`ci.yml`), builds and verifies the VSIX on Ubuntu, builds and smoke-tests the Windows NSIS x64 installer on Windows, and verifies the combined release directory with `scripts/desktop-release-assets.js verify-release` before publishing.

A stable GitHub release (for example `0.3.0`) publishes exactly eight verified assets before being marked Latest:

- `md-reader-rtl-hs-0.3.0.vsix` and `md-reader-rtl-hs-0.3.0.vsix.sha256`
- `md-reader-rtl-hs-latest.vsix` and `md-reader-rtl-hs-latest.vsix.sha256` (byte-identical to the versioned VSIX)
- `MdReaderRTL-0.3.0-win-x64-setup.exe` and `MdReaderRTL-0.3.0-win-x64-setup.exe.sha256`
- `MdReaderRTL-latest-win-x64-setup.exe` and `MdReaderRTL-latest-win-x64-setup.exe.sha256` (byte-identical to the versioned installer, with the alias filename in its checksum)

Stable direct links:

- [Latest stable VSIX](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix) and [its SHA-256 checksum](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix.sha256)
- [Latest Windows x64 installer](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/MdReaderRTL-latest-win-x64-setup.exe) and [its SHA-256 checksum](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/MdReaderRTL-latest-win-x64-setup.exe.sha256)
- Versioned VSIX: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v<VERSION>/md-reader-rtl-hs-<VERSION>.vsix` (append `.sha256` for checksum)
- Windows installer: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v<VERSION>/MdReaderRTL-<VERSION>-win-x64-setup.exe` (append `.sha256` for checksum)

Pre-releases (for example `v1.0.0-rc.1`) only carry versioned files and their checksums. The previous stable release continues to serve the latest aliases.

### Windows installer code signing

For direct EXE distribution, configure authorized code-signing credentials in repository/environment secrets (`WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`) before running the release workflow. If signing secrets are not configured, `electron-builder` builds an unsigned installer cleanly without using any development or self-signed certificate; document unsigned installers honestly and never claim an unsigned EXE is signed.

## Visual Studio Marketplace and Open VSX

- **Visual Studio Marketplace**: Register a Trusted Publishing policy for publisher `HamedSanaei`, owner `HamedSanaei`, repository `md-reader-rtl`, workflow `publish.yml`, and environment `marketplace` (or configure `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_CLIENT_SECRET` in `marketplace`). Dispatch **Publish extension** with the validated release tag and target `marketplace`.
- **Open VSX**: Store `OVSX_PAT` in the `open-vsx` GitHub environment and dispatch **Publish extension** with target `open-vsx`.

## Microsoft Store submission

The standalone Windows desktop app can be packaged as a Microsoft Store AppX (`MdReaderRTL-<VERSION>-win-x64.appx`) using real Microsoft Partner Center identity values. Store-unsigned AppX packages are uploaded only as workflow artifacts (`md-reader-rtl-microsoft-store-appx`) with SHA-256 checksums and are never published as public GitHub Release downloads.

### Version mapping

Microsoft Store requires a four-part MSIX/AppX version `Major.Minor.Build.0` with a nonzero `Major` component and a final `0` revision. Rather than altering the product's semantic version (`0.3.0`), `desktop/scripts/build-appx.js` uses a deterministic, strictly monotonic mapping:

- Semver `X.Y.Z` → Store package version `(X + 1).Y.Z.0`
- Example: product `0.3.0` → Store `Identity Version="1.3.0.0"`, product `1.0.0` → Store `Identity Version="2.0.0.0"`

The app manifest keeps product version `0.3.0`. The Store package version for this release is `1.3.0.0`.

### Capabilities and Store compliance

- Declares only `<rescap:Capability Name="runFullTrust" />` (required by Windows Desktop Bridge for Electron full-trust desktop apps) and `.md`/`.markdown` `<uap:FileTypeAssociation>` entries.
- Includes no competing auto-updater (`electronUpdaterAware: false`); updates are delivered exclusively through Microsoft Store.
- Offline-only with no telemetry, no user accounts, no cloud sync, and no external network requests except explicit user-clicked web/mailto links.

### First-time Partner Center setup and submission

1. Sign in to [Microsoft Partner Center](https://partner.microsoft.com/dashboard) with the authorized publisher account and reserve the app name **Md Reader RTL**.
2. Open **Product management → Product Identity** and copy the exact values assigned by Partner Center:
   - `MS_STORE_IDENTITY_NAME` (`Package/Identity/Name`)
   - `MS_STORE_PUBLISHER` (`Package/Identity/Publisher`, starting with `CN=`)
   - `MS_STORE_PUBLISHER_DISPLAY_NAME` (`Package/Properties/PublisherDisplayName`)
   - `MS_STORE_APPLICATION_ID` (defaults to `MdReaderRTL`)
3. Set those values as repository/environment variables (never hardcode fake or placeholder identities in source control), then build the AppX from the approved release commit:
   ```sh
   npm run build:appx --prefix desktop
   node desktop/scripts/check-appx.js desktop/release/MdReaderRTL-0.3.0-win-x64.appx
   ```
4. Run Windows App Certification Kit (`appcert.exe`) on Windows 10/11 against the generated AppX when preparing submission.
5. In Partner Center, complete listing metadata (description, screenshots, privacy policy stating offline/no-data-collection behavior, IARC age rating, free pricing, availability, and certification notes explaining that `runFullTrust` is required for the Electron desktop Markdown reader), upload `MdReaderRTL-0.3.0-win-x64.appx`, and submit for certification.
6. For future automated submissions, configure a manually approved GitHub environment (`microsoft-store`) with Partner Center / Microsoft Store Developer CLI (`msstore`) credentials; never expose Store publishing credentials to pull request workflows.

## Roll back

- **GitHub Release / VSIX**: Mark a problematic prerelease as superseded or direct users to the previous validated release tag. Users can reinstall an earlier VSIX with `code --install-extension <older.vsix> --force`, or uninstall/reinstall the previous Windows EXE installer.
- **Visual Studio Marketplace / Open VSX / Microsoft Store**: Ship a higher patched version restoring the verified behavior and follow each store's version removal or halt-rollout policy where applicable.
