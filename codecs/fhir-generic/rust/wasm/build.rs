fn main() {
    println!("cargo:rerun-if-env-changed=SHC_ZSTD_LIB_DIR");
    println!("cargo:rerun-if-changed=../zstd-c/zstd_enc.c");
    if let Ok(dir) = std::env::var("SHC_ZSTD_LIB_DIR") {
        println!("cargo:rustc-link-search=native={dir}");
        println!("cargo:rustc-link-lib=static=zstd_enc");
    }
}
