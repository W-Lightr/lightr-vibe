# 设计
WorkspaceHome 与 MessageComposer 复用 VoiceButton。useVoiceInput 使用 Web Speech API，通过语音事件和中间结果刷新静音计时。停止后等待服务最终结果，取消及切换会话后忽略迟到回调。无需额外录音流或后端命令。