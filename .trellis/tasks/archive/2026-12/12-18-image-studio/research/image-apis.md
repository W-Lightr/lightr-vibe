# 主流生图接口调研

2026-12-18 · 核对厂商文档，未使用账户密钥或发起付费请求。用户选定首版只对接 OpenAI Images 和兼容渠道。

## 接口与结果交付方式

| 接口与资料 | 请求 | 获取结果与适配差异 |
| --- | --- | --- |
| [OpenAI Images 生成](https://developers.openai.com/api/reference/resources/images/methods/generate) 和 [编辑](https://developers.openai.com/api/reference/resources/images/methods/edit) | Bearer 鉴权。POST /v1/images/generations 发送 JSON。POST /v1/images/edits 可用 multipart 提交原图、提示词及可选蒙版。 | GPT Image 读取 data 数组里的 b64_json。支持流式的模型还可返回局部图事件。兼容网关可能仅返回 URL 或仅实现生成。 |
| [OpenAI Responses](https://developers.openai.com/api/docs/guides/tools-image-generation) | POST /v1/responses，在对话中提供 image_generation 工具 | 从输出项中找 image_generation_call.result，适合连续改图。与 Lightr 的 MCP 工具是两个独立接口，使用 MCP 无须改用 Responses。 |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/image-generation) | Interactions 接口 POST /v1beta/interactions，使用 x-goog-api-key 和文档指定版本头。input 可组合文字和参考图。 | 依次读取各步骤中的图像内容，SDK 的 output_image 只取最后一幅。需要单独解析混合图文。 |
| [火山方舟 Seedream](https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh&redirect=1) | POST /api/v3/images/generations，JSON 内可传 image 和组图参数 | data 中可返回 url 或 b64_json。URL 有效期 24 小时。路径相似，编辑、尺寸与组图参数有差异，不能推断支持 OpenAI edits。 |
| [阿里云万相](https://help.aliyun.com/zh/model-studio/text-to-image-v2-api-reference) | 万相 2.6 文生图支持同步请求或通过 X-DashScope-Async 提交任务。部分早期版本只支持异步 HTTP。 | 同步从消息内容中取图，异步保存 task_id 并查询。任务和下载链接有时限，查询失败时不能再次提交生成请求。 |
| [Stability AI](https://platform.stability.ai/docs/api-reference/) | POST /v2beta/stable-image/generate/core，multipart 表单 | 由 Accept 决定返回图片字节或带 Base64 的 JSON。解析前检查内容类型。 |
| [fal 队列](https://fal.ai/docs/documentation/model-apis/inference/queue) | 向 queue.fal.run 提交模型对应的请求 | 保存请求 ID，按状态地址轮询或订阅，再获取结果。支持取消与回调，需处理排队与远端终态。 |
| [本地 ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes) | POST /prompt 提交工作流图 | 用 /ws 获取进度，/history/{prompt_id} 查记录，/view 取图。提示词和模型需映射到工作流节点。 |

## 首版兼容性验证

1. 配置的 Base URL 包含版本前缀，例如 https://api.openai.com/v1 。去掉尾部斜杠后拼接资源路径，保留代理自定义前缀。密钥只发给用户指定的渠道。
2. 文生图最小请求示例为 `{"model":"<渠道模型 ID>","prompt":"清晨的海边灯塔，版画风格"}`。按需加 size、quality、n、output_format、background。模型默认不支持的字段不发送。GPT Image 不强制传 response_format。
3. 编辑用 multipart 携带 model、prompt、image。不同渠道独立声明编辑支持。参考图不能被静默丢弃或在不支持编辑时降级成纯文字请求。
4. 对照 [OpenAI 生图指南](https://developers.openai.com/api/docs/guides/image-generation)，优先采用 auto、1024x1024、1536x1024、1024x1536 等尺寸。透明背景仅配支持透明的模型和格式。兼容渠道允许手填模型，不以 /models 响应判定生图可用性。
5. 验证每个 data 项，兼容 b64_json 和 url。下载临时链接不用渠道鉴权，限制重定向、地址、字节数和解码后像素。下载成功后本地持久化，历史与日志不留签名链接。
6. 测试空结果、错误 JSON、部分图片下载失败、鉴权失败、限流、内容策略拒绝、超时和取消。无法确认远端是否受理时告知可能计费，避免自动重复请求。

## OpenAI Images preset used by the first release

- Official preset: gpt-image-2.6-sunburst for detailed results and gpt-image-2.6-flare for fast iteration.
- Quality values accepted by the desktop bridge: auto, low, medium, high, xhigh, max.
- Compatible channels still opt in to capabilities explicitly because support cannot be inferred from the base URL or a generic model list.
