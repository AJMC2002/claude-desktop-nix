{
  alsa-lib,
  at-spi2-atk,
  at-spi2-core,
  atk,
  autoPatchelfHook,
  cairo,
  cups,
  dbus,
  expat,
  fetchurl,
  fontconfig,
  freetype,
  glib,
  gtk3,
  kdePackages,
  lib,
  libdrm,
  libgbm,
  libglvnd,
  libnotify,
  libcap_ng,
  libseccomp,
  libsecret,
  libuuid,
  libx11,
  libxcb,
  libxcomposite,
  libxdamage,
  libxext,
  libxfixes,
  libxkbcommon,
  libxrandr,
  libxtst,
  makeWrapper,
  nodejs,
  nspr,
  nss,
  pango,
  pipewire,
  stdenvNoCC,
  systemd,
  xdg-utils,
  xz,
}: let
  arch =
    {
      x86_64-linux = "amd64";
      aarch64-linux = "arm64";
    }.${
      stdenvNoCC.hostPlatform.system
    };
  hashes = {
    amd64 = "sha256-DJz/qqGj0PjlK5UDUe65M48RCmfr8qLf7bAXrtBaK2E=";
    arm64 = "sha256-dCVT/kyLJ0CKVKsC5eA2boo+E1GIlmOW2p5Iz5j0Jz4=";
  };
in
  stdenvNoCC.mkDerivation {
    pname = "claude-desktop";
    version = "20.10192.1";

    src = fetchurl {
      url = "https://downloads.claude.ai/claude-desktop/apt/stable/pool/main/c/claude-desktop/claude-desktop_20.10192.1_${arch}.deb";
      hash = hashes.${arch};
    };

    nativeBuildInputs = [autoPatchelfHook makeWrapper nodejs xz];
    buildInputs = [
      alsa-lib
      at-spi2-atk
      at-spi2-core
      atk
      cairo
      cups
      dbus
      expat
      fontconfig
      freetype
      glib
      gtk3
      libdrm
      libgbm
      libglvnd
      libnotify
      libcap_ng
      libseccomp
      libsecret
      libuuid
      libx11
      libxcb
      libxcomposite
      libxdamage
      libxext
      libxfixes
      libxkbcommon
      libxrandr
      libxtst
      nspr
      nss
      pango
      pipewire
      systemd
    ];

    unpackPhase = ''
      runHook preUnpack
      ar x "$src"
      runHook postUnpack
    '';

    installPhase = ''
      mkdir -p "$out/usr/lib" "$out/usr/share/icons"
      tar -xJf data.tar.xz --no-same-owner --no-same-permissions -C "$out" \
        ./usr/lib/claude-desktop \
        ./usr/share/applications/com.anthropic.Claude.desktop \
        ./usr/share/icons/hicolor
      mv "$out/usr/lib" "$out/lib"
      mv "$out/usr/share" "$out/share"
      rmdir "$out/usr"
      # Anthropic hardcodes FHS paths; NixOS supplies these tools in the wrapper PATH.
      node ${./patch-keyring.mjs} "$out/lib/claude-desktop/resources/app.asar"
      # Setuid sandbox cannot work in the Nix store; Electron uses user namespaces.
      rm "$out/lib/claude-desktop/chrome-sandbox"
      substituteInPlace "$out/share/applications/com.anthropic.Claude.desktop" \
        --replace-fail 'Exec=claude-desktop ' "Exec=$out/bin/claude-desktop "
      makeWrapper "$out/lib/claude-desktop/claude-desktop" "$out/bin/claude-desktop" \
        --chdir "$out/lib/claude-desktop" \
        --set CB ${systemd}/bin/busctl \
        --set CS ${libsecret}/bin/secret-tool \
        --set CK ${kdePackages.kwallet}/bin/kwallet-query \
        --prefix PATH : ${lib.makeBinPath [libsecret kdePackages.kwallet xdg-utils]} \
        --prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [libsecret libglvnd libgbm]}
    '';

    meta = {
      description = "Official Claude Desktop Linux beta packaged for Nix";
      homepage = "https://claude.ai/download";
      license = lib.licenses.unfree;
      mainProgram = "claude-desktop";
      platforms = ["x86_64-linux" "aarch64-linux"];
    };
  }
