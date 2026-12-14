{
  description = "zachpmanson/fluux-messenger fork — dev shell + built web bundle";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-26.05";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = import nixpkgs { inherit system; };
        pnpm = pkgs.pnpm_11;
        package = builtins.fromJSON (builtins.readFile ./package.json);
      in
      assert package.packageManager == "pnpm@${pnpm.version}";
      {
        devShells.default = pkgs.mkShell {
          # The platform-policy tests generate a temporary local TLS certificate.
          packages = [ pkgs.nodejs_24 pnpm pkgs.openssl ];
        };

        # The built static web bundle, served same-origin by caddy on naboo
        # (replacing the converse.js fork). Only the *web* target is packaged
        # here — the Tauri desktop builds would drag in rustPlatform + a
        # cargoHash + webkitgtk, and naboo only needs the static site.
        #
        packages.default = self.packages.${system}.fluux;
        packages.fluux = pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
          pname = "fluux";
          inherit (package) version;
          src = ./.;

          FLUUX_DEPLOY_REVISION = self.rev or "";
          nativeBuildInputs = [ pkgs.nodejs_24 pnpm pkgs.pnpmConfigHook ];
          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname src;
            inherit pnpm;
            # Archive the normalized v11 SQLite dump, not the raw database
            # or derived virtual-store contents.
            fetcherVersion = 5;
            # Discard disposable fetch outputs before compressing the store.
            # pnpmConfigHook installs a fresh hoisted tree from the archive.
            prePnpmInstall = ''
              export pnpm_config_cache_dir="$(mktemp -d)"
            '';
            postInstall = ''
              rm -rf "$pnpm_config_cache_dir" node_modules \
                apps/fluux/node_modules packages/fluux-sdk/node_modules
            '';
            # Release the unpacked v5 store before Nix registers the archive.
            # The fetcher makes its directories read-only during normalization.
            postFixup = ''
              find "$storePath" -type d -exec chmod u+w {} +
              rm -rf "$storePath"
            '';
            # See FORK.md for the lock and hash refresh procedure.
            hash = "sha256-OexxF7n6cF30g5J/GLPiAGH27qWleX7pggh8h/OaEl8=";
          };

          buildPhase = ''
            runHook preBuild
            # pnpmConfigHook installs offline and skips install scripts.
            pnpm rebuild esbuild
            pnpm run postinstall
            pnpm run build
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            mkdir -p $out
            cp -r apps/fluux/dist $out/dist
            runHook postInstall
          '';
        });
      });
}
