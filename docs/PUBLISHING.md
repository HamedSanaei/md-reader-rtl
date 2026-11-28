# Release and publishing

## Prepare a VSIX

1. Start from a reviewed, tested commit on `main`. Update `package.json`, the lockfile, and `CHANGELOG.md` together.
2. Run `npm ci`, `npm test`, `npm run package`, `npm run test:vsix`, and `npm run test:integration -- --packaged`.
3. Review the Light and Dark screenshots. Use the GitHub **Package release** workflow on `main` for a dry run. Download and validate its VSIX artifact.
4. Push a tag matching the manifest version when the release is approved. The tag workflow creates the GitHub release and uploads the versioned VSIX and its SHA-256 checksum. Preview versions create prereleases.

## Set up registries

- Create the Visual Studio Marketplace publisher with the ID `HamedSanaei`. Register a Trusted Publishing policy for owner `HamedSanaei`, repository `md-reader-rtl`, workflow `publish.yml`, and environment `marketplace`. A private repository must complete the first approved token exchange within 48 hours of policy creation. The workflow uses short-lived OIDC credentials by default. Microsoft retires global Azure DevOps PATs on December 1, 2026. [Official Marketplace publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
- For an approved Microsoft Entra service principal with publisher access, set `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` as environment variables and store `AZURE_CLIENT_SECRET` as an environment secret in `marketplace`. The workflow selects Entra authentication when the secret is configured.
- Sign in to Open VSX, accept the publisher agreement, and create or claim the namespace for `HamedSanaei`. Create an Open VSX access token. Store it as `OVSX_PAT` in the GitHub environment named `open-vsx`. [Official Open VSX publishing guide](https://github.com/eclipse-openvsx/openvsx/wiki/Publishing-Extensions)
- Configure environment reviewers if the repository plan supports them. When explicitly approved for Marketplace publishing, dispatch **Publish extension** with the validated release tag and target `marketplace`. The workflow verifies the release checksum, version, extension ID `HamedSanaei.md-reader-rtl-hs`, and 1024 KB icon limit before it uses Marketplace credentials. Check that screenshots and documentation resolve for registry users before making a public listing.

## Roll back

For a project prerelease, mark the GitHub release as superseded and direct users to the last validated VSIX. Reinstall it with `code --install-extension <older.vsix> --force`. If a registry version needs public rollback, ship a higher patched version restoring the verified behavior and follow the registry's version removal policy where applicable.
