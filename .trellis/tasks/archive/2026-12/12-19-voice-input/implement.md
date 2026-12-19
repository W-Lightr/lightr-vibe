# 实施与验证
1. 清除离线引擎、下载服务、入口和依赖。
2. 保留在线识别和录音按钮，加入静音结束及草稿保护。
3. 运行 node --test tests/voiceInput.mjs、pnpm build、cargo check --locked --manifest-path src-tauri/Cargo.toml --lib。