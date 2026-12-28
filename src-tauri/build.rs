fn main() {
    tauri_build::build();
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        println!(
            "cargo:rustc-link-search=native={}",
            std::env::var("OUT_DIR").unwrap()
        );
    }
}
