fn main() {
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=speech.cpp");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        cc::Build::new()
            .cpp(true)
            .file("speech.cpp")
            .flag_if_supported("/std:c++17")
            .flag_if_supported("/EHsc")
            .compile("tracker_speech");
        for lib in ["sapi", "ole32", "uuid", "winmm"] {
            println!("cargo:rustc-link-lib={lib}");
        }
    }
    tauri_build::build()
}
