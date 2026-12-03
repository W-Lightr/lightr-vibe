// browser_eval 的结果渲染器：在**页面主世界**执行，只把值描述成
// `{ ok, kind, value, truncated }` 的 JSON 文本。
//
// 这里用的一切都属于页面：它的内建对象、原型和 JSON.stringify。页面可以
// 篡改它们，让结果说谎——宿主不会拿返回值做地址、origin、授权或陈旧判断，
// 那些只来自隔离世界与 registry。宿主只把这段文本当页面内容交给模型。
//
// 唯一欠下的是：应答总会出现、有界、可解析。因此整体包在 try/catch 里，
// 每个属性读取单独 try/catch，并对字符数与深度设上限。

var __lightrEvalLimit = 4000
var __lightrEvalDepth = 6

var __lightrEvalClip = function (text, limit) {
  if (typeof text !== "string") text = String(text)
  if (text.length <= limit) return [text, false]
  var end = limit
  // 不切在代理对中间：JSON.stringify 会为半个字符发出转义，宿主解析会失败。
  var last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return [text.slice(0, end), true]
}

var __lightrEvalEnvelope = function (kind, text) {
  var clipped = __lightrEvalClip(text, __lightrEvalLimit)
  return JSON.stringify({
    ok: true,
    kind: kind,
    value: clipped[0],
    truncated: clipped[1],
  })
}

var __lightrEvalError = function (e) {
  var text
  try {
    var head = ""
    try {
      var message = e.message
      if (typeof message === "string") {
        var name = e.name
        head = (typeof name === "string" && name ? name : "Error") + ": " + message
      }
    } catch (ignored) {}
    var stack = ""
    try {
      var raw = e.stack
      if (typeof raw === "string") stack = raw
    } catch (ignored) {}
    if (stack) {
      text = head && stack.indexOf(head) !== 0 ? head + "\n" + stack : stack
    } else {
      text = head || String(e)
    }
  } catch (ignored) {
    text = "页面抛出了一个无法描述的错误"
  }
  return __lightrEvalEnvelope("exception", text)
}

// 有界序列化：循环引用与过深结构都替换成可读标记。每一项单独 try/catch，
// 页面对象的 getter 抛错不会让整个结果消失。
var __lightrEvalSeen = function (seen, value) {
  for (var i = 0; i < seen.length; i++) {
    if (seen[i] === value) return true
  }
  return false
}

var __lightrEvalJson = function (value, depth, seen) {
  if (value === null) return "null"
  var kind = typeof value
  if (kind === "string") return JSON.stringify(value)
  if (kind === "number") return isFinite(value) ? String(value) : "null"
  if (kind === "boolean") return value ? "true" : "false"
  if (kind === "bigint") return JSON.stringify(String(value))
  if (kind === "undefined" || kind === "function" || kind === "symbol") return "null"
  if (depth >= __lightrEvalDepth) return JSON.stringify("[max depth]")
  if (__lightrEvalSeen(seen, value)) return JSON.stringify("[circular]")

  seen.push(value)
  try {
    var array = false
    try {
      array = Array.isArray(value)
    } catch (ignored) {}
    if (array) {
      var items = []
      var length = 0
      try {
        length = value.length
      } catch (ignored) {}
      for (var i = 0; i < length; i++) {
        try {
          items.push(__lightrEvalJson(value[i], depth + 1, seen))
        } catch (ignored) {
          items.push("null")
        }
      }
      return "[" + items.join(",") + "]"
    }
    var parts = []
    var keys
    try {
      keys = Object.keys(value)
    } catch (ignored) {
      keys = []
    }
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k]
      var rendered
      try {
        rendered = __lightrEvalJson(value[key], depth + 1, seen)
      } catch (ignored) {
        rendered = "null"
      }
      parts.push(JSON.stringify(String(key)) + ":" + rendered)
    }
    return "{" + parts.join(",") + "}"
  } finally {
    seen.pop()
  }
}

var __lightrEvalRender = function (value) {
  try {
    if (value === undefined) return __lightrEvalEnvelope("undefined", "undefined")
    if (value === null) return __lightrEvalEnvelope("value", "null")
    var kind = typeof value
    if (kind === "string") return __lightrEvalEnvelope("string", value)
    if (kind === "number" || kind === "boolean" || kind === "bigint") {
      return __lightrEvalEnvelope("value", String(value))
    }
    if (kind === "symbol") return __lightrEvalEnvelope("value", String(value))
    if (kind === "function") {
      var name = ""
      try {
        name = String(value.name || "")
      } catch (ignored) {}
      return __lightrEvalEnvelope("function", "function " + (name || "(anonymous)"))
    }
    try {
      if (typeof value.nodeType === "number" && value.nodeName) {
        var described = "[object HTMLElement]"
        try {
          described = Object.prototype.toString.call(value)
        } catch (ignored) {}
        return __lightrEvalEnvelope("unrenderable", described)
      }
    } catch (ignored) {}
    return __lightrEvalEnvelope("json", __lightrEvalJson(value, 0, []))
  } catch (e) {
    var reason = "结果无法渲染"
    try {
      reason += "：" + String(e)
    } catch (ignored) {}
    return __lightrEvalEnvelope("unrenderable", reason)
  }
}
