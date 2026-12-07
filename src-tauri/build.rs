fn main() {
    println!("cargo:rerun-if-changed=src/bin/lightr_ask_mcp.rs");
    // tauri-build 只为 tauri.conf.json 发 rerun-if-changed；Windows 图标是 build.rs
    // 阶段由 winres 嵌入 exe 的，不监视 icons 目录的话，替换图标后增量构建不会
    // 重跑 build.rs，exe 里仍是旧图标（2026-12-07 图标更换踩过这个坑）。
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
