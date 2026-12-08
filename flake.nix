{
  description = "SHC2 reproducible WASM codec & asset build environment (Nix + Nix-in-Docker)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { self, nixpkgs, rust-overlay }:
    let
      supportedSystems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" "x86_64-darwin" ];
      forAllSystems = f: nixpkgs.lib.genAttrs supportedSystems (system: f system);
    in
    {
      packages = forAllSystems (system:
        let
          pkgs = import nixpkgs {
            inherit system;
            overlays = [ (import rust-overlay) ];
          };

          rustToolchain = pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml;

          # Pin exact Binaryen version_133 on x86_64-linux (matching CI & tools/assets-manifest.json)
          # with autoPatchelfHook so the official release binary runs cleanly inside Nix / nixos/nix.
          binaryen133 =
            if system == "x86_64-linux" then
              pkgs.stdenv.mkDerivation {
                pname = "binaryen";
                version = "133";
                src = pkgs.fetchurl {
                  url = "https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-x86_64-linux.tar.gz";
                  sha256 = "2dc9c7813f5375db93d96ead4b78222fcc3e2677bbb832297af4797782a37489";
                };
                nativeBuildInputs = [ pkgs.autoPatchelfHook ];
                buildInputs = [ pkgs.stdenv.cc.cc.lib ];
                installPhase = ''
                  mkdir -p $out/bin $out/lib
                  cp -r bin/* $out/bin/
                  if [ -d lib ]; then cp -r lib/* $out/lib/; fi
                '';
              }
            else
              pkgs.binaryen;

          # Fixed-output pinned external build inputs (public HL7 FHIR spec packages +
          # canonical minimal NDJSON lookup tables hosted on GitHub Releases).
          r4CoreTgz = pkgs.fetchurl {
            url = "https://packages.fhir.org/hl7.fhir.r4.core/4.0.1";
            name = "hl7.fhir.r4.core-4.0.1.tgz";
            sha256 = "ebd7731df7d36b5b7d39d5fb6c9d77b44bb7fe5742f1a2e87f164738c3289d44";
          };
          thoTgz = pkgs.fetchurl {
            url = "https://packages.fhir.org/hl7.terminology/7.5.0";
            name = "hl7.terminology-7.5.0.tgz";
            sha256 = "c54ebe534cd3f2474459eaed68e54c34f09b003766605b19e5552db376f2cc42";
          };
          xverTgz = pkgs.fetchurl {
            url = "https://packages.fhir.org/hl7.fhir.xver-extensions/0.1.0";
            name = "hl7.fhir.xver-extensions-0.1.0.tgz";
            sha256 = "f3bb9fa2083402e88a02b41f433655274e8a1cca563211c8f7ba6fd0badf537a";
          };
          lookupTablesTgz = pkgs.fetchurl {
            url = "https://github.com/jmandel/shc2-poc/releases/download/build-inputs-v1/lookup-tables-v1.tar.gz";
            name = "lookup-tables-v1.tar.gz";
            sha256 = "ee034e64d9bcebc36f3cf46324859e46e7d4453dc30f83052c6f7ff4ea79b126";
          };

          reproEnv = pkgs.buildEnv {
            name = "shc2-repro-env";
            paths = [
              rustToolchain
              binaryen133
              pkgs.stdenv.cc
              pkgs.bun
              pkgs.zstd
              pkgs.brotli
              pkgs.gnutar
              pkgs.gzip
              pkgs.coreutils
              pkgs.findutils
              pkgs.gawk
              pkgs.gnused
              pkgs.gnugrep
              pkgs.diffutils
              pkgs.bashInteractive
              pkgs.git
              pkgs.curl
              pkgs.cacert
            ];
          };

          buildInputsBundle = pkgs.runCommand "shc2-build-inputs" {
            nativeBuildInputs = [ pkgs.gnutar pkgs.gzip ];
          } ''
            mkdir -p $out/fhir-packages/hl7.fhir.r4.core#4.0.1
            mkdir -p $out/fhir-packages/hl7.terminology#7.5.0
            mkdir -p $out/fhir-packages/hl7.fhir.xver-extensions#0.1.0
            tar -xzf ${r4CoreTgz} -C $out/fhir-packages/hl7.fhir.r4.core#4.0.1
            tar -xzf ${thoTgz} -C $out/fhir-packages/hl7.terminology#7.5.0
            tar -xzf ${xverTgz} -C $out/fhir-packages/hl7.fhir.xver-extensions#0.1.0
            tar -xzf ${lookupTablesTgz} -C $out
          '';
        in
        {
          repro-env = reproEnv;
          build-inputs = buildInputsBundle;
          default = reproEnv;
        });

      devShells = forAllSystems (system: {
        default =
          let
            pkgs = import nixpkgs { inherit system; };
          in
          pkgs.mkShell {
            packages = [ self.packages.${system}.repro-env ];
            shellHook = ''
              export FHIR_PACKAGE_CACHE="${self.packages.${system}.build-inputs}/fhir-packages"
              export SHC2_TERMPACK_JSON="${self.packages.${system}.build-inputs}/tables.ndjson"
            '';
          };
      });
    };
}
