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
        pnpm = pkgs.pnpm_10;
        package = builtins.fromJSON (builtins.readFile ./package.json);
      in
      assert package.packageManager == "pnpm@${pnpm.version}";
      {
        devShells.default = pkgs.mkShell {
          packages = [ pkgs.nodejs_24 pnpm ];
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

          nativeBuildInputs = [ pkgs.nodejs_24 pnpm pkgs.pnpmConfigHook ];
          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname src;
            inherit pnpm;
            fetcherVersion = 3;
            # See FORK.md for the lock and hash refresh procedure.
            hash = "sha256-AYk7co/WV0wTfwF4kuY8CjgIysvYYM+M+Fr/Ast9Qt0=";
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
