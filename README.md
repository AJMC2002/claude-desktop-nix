# Claude Desktop for Nix

[![LinkedIn](https://img.shields.io/badge/LinkedIn-0A66C2?style=flat-square)](https://www.linkedin.com/in/le-moski)
[![Donate](https://img.shields.io/badge/Donate-C2410C?style=flat-square)](https://github.com/AJMC2002/AJMC2002/blob/main/DONATE.md)
[![More projects](https://img.shields.io/badge/More_projects-333?style=flat-square&logo=github)](https://github.com/AJMC2002?tab=repositories)
[![License](https://img.shields.io/badge/License-MIT-555?style=flat-square)](LICENSE)

Nix flake for [Anthropic's official Linux beta](https://support.claude.com/en/articles/10065433-install-claude-desktop). Supports x86_64 and aarch64 Linux. Downloads version-pinned `.deb` files from Anthropic's signed APT repository, with hashes pinned in `package.nix`.

```sh
nix run github:AJMC2002/claude-desktop-nix
```

NixOS flake usage:

```nix
inputs.claude-desktop.url = "github:AJMC2002/claude-desktop-nix";

# In a module receiving inputs and pkgs:
environment.systemPackages = [
  inputs.claude-desktop.packages.${pkgs.stdenv.hostPlatform.system}.default
];
```

The package installs `claude-desktop`, Anthropic's `.desktop` file, and hicolor icons. Desktop environments should add it to their application launcher; refresh the launcher or start a new session if it does not appear immediately.

### Browser cookie import

Cookie import from Chrome or Firefox requires Claude and the browser to run in the same logged-in desktop session. Chrome also needs access to the Secret Service or wallet backend protecting its cookie key. This package includes the required `libsecret` runtime support and `secret-tool`, but cannot unlock the session's credential store.

- **KDE Plasma:** unlock KDE Wallet before importing.
- **GNOME:** unlock GNOME Keyring before importing.
- **Other or standalone sessions:** run an available Secret Service provider and keep Claude, the browser, and D-Bus in the same user session.

Do not copy browser cookies or keyring files manually.

Previous versions were verified on x86_64 NixOS with ELF linking, `--version`, desktop-entry validation, and an actual sandboxed Wayland window. Updates are build-tested, not GUI-tested. Login, account-dependent features, cookie import, ARM64 runtime behavior, and Cowork are not covered by automation. Cowork requires KVM/QEMU and about 25 GB free disk space; this package does not configure those system features.

## Updates and releases

[Update Claude Desktop](https://github.com/AJMC2002/claude-desktop-nix/actions/workflows/update.yml) runs daily at 08:23 UTC (GitHub schedules can be delayed), or manually through **Actions → Update Claude Desktop → Run workflow** on `main`. It:

1. Verifies the official APT `Release`/`Release.gpg` with the checked-in Anthropic key, checks metadata expiry, then verifies both architecture indexes using signed SHA256 checksums and by-hash URLs.
2. Requires the latest amd64 and arm64 versions to agree; downloads both `.deb` files and validates their sizes, SHA256 hashes, package names, versions and architectures before changing `package.nix`. Downgrades, same-version hash changes and unfamiliar version formats fail for manual review.
3. Runs updater tests, evaluates both architectures and builds natively on GitHub's x86_64 and ARM64 Ubuntu runners using the existing `flake.lock`. Unchanged scheduled runs skip builds and publication; manual runs always build, including for release recovery.
4. Only after all checks succeed, atomically pushes the update commit and `v<VERSION>` tag to `main`, then creates a GitHub release. An unchanged version already released is a no-op. If only release creation failed, rerun against the same commit to finish it. Existing tags are never replaced; concurrent changes to `main` stop publication and require a fresh run.

Publication is in the same workflow: commits/tags made with `GITHUB_TOKEN` do **not** trigger other push/tag workflows. Only the final job has `contents: write`; no PAT or repository secret is needed. Repository rules must permit that job to push `main` and version tags. Public-repository ARM runners are required; if either build fails or is unavailable, nothing is published. GitHub may disable scheduled workflows after prolonged repository inactivity; re-enable/run manually if necessary. A repository changed after a failed tag/release operation may need manual release recovery rather than retagging.

The pinned key comes from [Anthropic's official key endpoint](https://downloads.claude.ai/claude-desktop/key.asc); its fingerprint is `31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE`, as published in the installation guide. Key rotations require manual verification and a reviewed key update. On 2026-12-26 the upstream `InRelease` had a bad signature, while the detached `Release.gpg` verified correctly; the updater uses the standard detached signature path and never falls back to unsigned metadata. Publication races, expired metadata or signature failures safely stop the run; retry once upstream is consistent.

To update locally (Node.js 24, curl, GnuPG and dpkg required):

```sh
node --test scripts/update.test.mjs
nix shell --inputs-from . nixpkgs#nodejs nixpkgs#curl nixpkgs#gnupg nixpkgs#dpkg \
  --command node scripts/update.mjs
for system in x86_64-linux aarch64-linux; do
  nix eval --impure --no-update-lock-file --raw ".#packages.$system.default.drvPath"
done
NIXPKGS_ALLOW_UNFREE=1 nix build --impure --no-link .#default
git diff --check
git diff --exit-code -- flake.lock
```

The updater changes only the version, URL and architecture hashes in `package.nix`; it does not commit, publish, update nixpkgs or execute downloaded packages. Failed verification leaves the pins untouched. Review and build locally before committing; the manual workflow performs the full two-architecture publication gate.

The packaging code is MIT-licensed. Claude Desktop itself is proprietary Anthropic software and is not redistributed here. NixOS is not an officially supported Linux distribution for the app.
