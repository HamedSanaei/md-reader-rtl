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
4. On Linux x86_64, run standalone desktop packaging verification:
   - `npm ci --prefix desktop`
   - `npm test --prefix desktop`
   - `npm run build:linux --prefix desktop`
5. Run the GitHub **Package release** workflow on `main` (`workflow_dispatch`) for a packaging dry run, and inspect the uploaded VSIX, Windows installer, Linux `.deb`/`.pacman` packages, and (when configured) Store AppX artifacts.
6. Push an annotated or lightweight tag `v<VERSION>` pointing to the approved merged commit on `main`. Never create a production tag from an unmerged feature branch, and never move or overwrite an existing published tag.

## GitHub Release assets

The **Package release** workflow runs the full cross-platform CI matrix (`ci.yml`), builds and verifies the VSIX on Ubuntu, builds and smoke-tests the Windows NSIS x64 installer on Windows, builds and inspects the Linux x86_64 `.deb` and Arch `pacman` packages on Ubuntu, and verifies the combined release directory with `scripts/desktop-release-assets.js verify-release` before publishing.

A stable GitHub release (for example `0.3.0`) publishes exactly twelve verified assets before being marked Latest:

- `md-reader-rtl-hs-0.3.0.vsix` and `md-reader-rtl-hs-0.3.0.vsix.sha256`
- `md-reader-rtl-hs-latest.vsix` and `md-reader-rtl-hs-latest.vsix.sha256` (byte-identical to the versioned VSIX)
- `MdReaderRTL-0.3.0-win-x64-setup.exe` and `MdReaderRTL-0.3.0-win-x64-setup.exe.sha256`
- `MdReaderRTL-latest-win-x64-setup.exe` and `MdReaderRTL-latest-win-x64-setup.exe.sha256` (byte-identical to the versioned installer, with the alias filename in its checksum)
- `MdReaderRTL-0.3.0-linux-x64.deb` and `MdReaderRTL-0.3.0-linux-x64.deb.sha256`
- `MdReaderRTL-0.3.0-linux-x64.pacman` and `MdReaderRTL-0.3.0-linux-x64.pacman.sha256`

Stable direct links:

- [Latest stable VSIX](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix) and [its SHA-256 checksum](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix.sha256)
- [Latest Windows x64 installer](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/MdReaderRTL-latest-win-x64-setup.exe) and [its SHA-256 checksum](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/MdReaderRTL-latest-win-x64-setup.exe.sha256)
- Versioned VSIX: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v<VERSION>/md-reader-rtl-hs-<VERSION>.vsix` (append `.sha256` for checksum)
- Windows installer: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v<VERSION>/MdReaderRTL-<VERSION>-win-x64-setup.exe` (append `.sha256` for checksum)
- Linux Debian/Ubuntu x86_64: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v<VERSION>/MdReaderRTL-<VERSION>-linux-x64.deb` (append `.sha256` for checksum)
- Linux Arch x86_64: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v<VERSION>/MdReaderRTL-<VERSION>-linux-x64.pacman` (append `.sha256` for checksum)

Pre-releases (for example `v1.0.0-rc.1`) only carry versioned files and their checksums (eight assets total). The previous stable release continues to serve the latest aliases. Linux packages are versioned only (no `latest` alias).

### Windows installer code signing

For direct EXE distribution, configure authorized code-signing credentials in repository/environment secrets (`WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`) before running the release workflow. If signing secrets are not configured, `electron-builder` builds an unsigned installer cleanly without using any development or self-signed certificate; document unsigned installers honestly and never claim an unsigned EXE is signed.

## Visual Studio Marketplace and Open VSX

### One-tag stable Marketplace release

Pushing a validated stable `vX.Y.Z` tag on an approved `main` commit runs **Package release** (`.github/workflows/release.yml`), which executes:

1. Full CI validation (`validate`), Ubuntu VSIX packaging (`package`), Windows desktop packaging (`package-desktop`), and Linux desktop packaging (`package-linux`). Before upload, `package-linux` runs the Debian and Arch install, launch, upgrade and removal checks against its own staged packages in clean containers, then verifies their checksums again.
2. Combined asset verification and GitHub Release creation (`release`), producing the validated channel (`stable`) and exact versioned VSIX SHA-256 digest.
3. Automatic Visual Studio Marketplace publication (`publish-marketplace`), which calls `.github/workflows/publish.yml` via `workflow_call` with the exact tag, `target: marketplace`, `expected_sha256`, and `require_stable: true`.

Automatic publication **never** runs on ordinary branch pushes, pull requests, manual **Package release** dry runs (`workflow_dispatch`), prerelease tags (for example `v1.0.0-rc.1`), mismatched/unmerged tags, or when any validation/packaging/release job fails. Prereleases remain GitHub Releases only. Open VSX remains manual, and Microsoft Store submission remains a separate process.

### One-time credential, environment, and tag protection setup

Before expecting unattended Marketplace publication on the next real stable release, an authorized repository maintainer must configure and verify:

- **GitHub tag protection**: Protect `v*.*.*` tags so only authorized maintainers can create release tags pointing to approved `main` commits.
- **GitHub `marketplace` environment**:
  - Restrict deployment branches/tags to trusted release tags (`v*.*.*`) and never expose publishing credentials to pull request or build workflows.
  - Per-release manual approval: unattended publication requires no per-release required reviewers on the `marketplace` environment. Only remove required reviewers if the repository owner intentionally chooses unattended tag-driven publishing; otherwise the `publish` job will pause awaiting approval.
- **Visual Studio Marketplace authentication (OIDC preferred)**:
  - Register a Marketplace **Trusted Publishing** policy for publisher `HamedSanaei` (`HamedSanaei.md-reader-rtl-hs`), owner `HamedSanaei`, repository `md-reader-rtl`, and environment `marketplace`.
  - **Reusable workflow identity note**: GitHub OIDC tokens issued inside a reusable workflow carry both the caller (`release.yml`) and called (`publish.yml`) workflow claims (`workflow_ref` / `job_workflow_ref`). Verify which workflow filename Visual Studio Marketplace's Trusted Publishing policy validates for reusable workflows (`release.yml` vs `publish.yml`) and register the exact matching policy (do not broaden trust to arbitrary branches or pull requests). Live Marketplace OIDC policy matching must be verified on an actual authorized release.
  - **Azure credential fallback**: If using Entra ID instead of OIDC, configure `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` (variables) and `AZURE_CLIENT_SECRET` (secret) **inside the `marketplace` environment** (not as repository-level secrets, because `release.yml` intentionally does not pass `secrets: inherit`).
- **Open VSX (manual)**: Store `OVSX_PAT` in the `open-vsx` GitHub environment and dispatch **Publish extension** with the existing validated release tag and target `open-vsx`.

### Verification, workflow inputs, status reporting, and safe recovery

`.github/workflows/publish.yml` accepts explicit typed inputs on both triggers and never infers stable/prerelease policy from `github.event_name`:

- `tag` (`string`, required): Existing GitHub release tag (for example `v0.3.0`).
- `target` (`choice` / `string`, required): Allowed registry (`marketplace` or `open-vsx`).
- `expected_sha256` (`string`, optional): Verified SHA-256 hex digest of the versioned VSIX from the `release` job (passed automatically by `release.yml`).
- `require_stable` (`boolean`): **Required** on `workflow_call` (`release.yml` passes `require_stable: true`), and optional with **default `true`** on `workflow_dispatch`. Uncheck `require_stable` on manual dispatch only for intentional manual prerelease publication (for example to Open VSX). When `require_stable` is `true`, both SemVer prerelease tags and GitHub releases with `isPrerelease == true` are rejected.

Before requesting credentials or checking out tag code, `publish.yml` verifies via the GitHub API that `require_stable` is explicitly `"true"` or `"false"`, the target is allowed, the tag resolves to a commit that is an ancestor of `main`, the GitHub release is published (not a draft, and non-prerelease whenever `require_stable` is `true`), and the exact versioned VSIX and `.sha256` assets exist. The `publish` job then checks out that exact resolved commit SHA with `persist-credentials: false`, downloads the exact versioned VSIX and `.sha256` from the GitHub release, verifies canonical checksum filename/digest equality, matches the release job's `expected_sha256` candidate digest, and runs `scripts/check-vsix.js` without rebuilding.

Status is reported separately in the workflow summary for:

1. **GitHub Release**: tag, channel, and verified versioned VSIX SHA-256.
2. **Registry upload**: `published`, `already-published-verified` (matching registry SHA-256), or `already-published-unverified` (version already listed without byte-equivalent registry digest proof, flagging maintainer verification rather than masking a mismatch).
3. **Public listing availability and post-publish digest verification**: if the post-publish registry metadata exposes a SHA-256 digest, it must exactly match the uploaded VSIX SHA-256 (any mismatch fails the job with an integrity error); if the registry does not expose a digest, the listing is reported as visible with byte-equivalence unverified; if not yet visible, Marketplace processing can take several minutes after a successful upload—confirm the public listing shows the new semantic version after processing completes.

If Marketplace publication fails while the GitHub Release already succeeded, **do not delete or recreate the tag or GitHub Release**:

- Re-run only the failed `publish-marketplace` job from the **Package release** workflow run (the `release` job is not re-executed), **or**
- Manually dispatch **Publish extension** (`.github/workflows/publish.yml`) with the existing validated tag (for example `v0.3.0`) and target `marketplace`.

Concurrent attempts for the same registry and version are serialized with `cancel-in-progress: false`, and existing exact versions are detected explicitly before invoking `vsce publish` or `ovsx publish`.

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
