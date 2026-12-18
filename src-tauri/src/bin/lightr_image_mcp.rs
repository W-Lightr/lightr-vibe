//! Stdio companion for interactive image tools. Credentials stay in the main process.
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Write};
use std::net::TcpStream;
use std::time::Duration;

struct Bridge {
    socket: String,
    token: String,
    conn_id: String,
}

fn main() -> io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |key: &str| {
        args.chunks_exact(2)
            .find(|p| p[0] == key)
            .map(|p| p[1].clone())
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing bridge argument"))
    };
    let bridge = Bridge {
        socket: arg("--socket")?,
        token: arg("--token")?,
        conn_id: arg("--conn-id")?,
    };
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Ok(msg) = serde_json::from_str::<Value>(&line?) else {
            continue;
        };
        if let Some(reply) = handle(&msg, &bridge) {
            writeln!(out, "{reply}")?;
            out.flush()?;
        }
    }
    Ok(())
}

fn handle(msg: &Value, bridge: &Bridge) -> Option<Value> {
    let id = msg.get("id")?;
    let error = |code, message: &str| {
        Some(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}))
    };
    let result = match msg["method"].as_str()? {
        "initialize" => json!({
            "protocolVersion":"2024-11-05","capabilities":{"tools":{}},
            "serverInfo":{"name":"lightr-image","version":env!("CARGO_PKG_VERSION")}
        }),
        "ping" => json!({}),
        "tools/list" => json!({"tools":[
            {
                "name":"image_generate",
                "description":"使用用户的默认生图渠道，根据提示词生成图片并保存到本机生图广场，可能计费。仅在用户要求生图时调用。若返回 pending，使用 image_status 查询，切勿重复生成。",
                "inputSchema":{"type":"object","required":["prompt"],"additionalProperties":false,
                    "properties":{
                        "prompt":{"type":"string","minLength":1,"maxLength":32000},
                        "size":{"type":"string","pattern":"^(auto|1K|2K|4K|[1-9][0-9]{0,4}[xX][1-9][0-9]{0,4})$","description":"自动、1K、2K、4K，或宽x高（建议按 16 倍数对齐，单边不超过 8192，总像素不超过 24 MP）"},
                        "n":{"type":"integer","minimum":1,"maximum":8,"default":1}
                    }
                }
            },
            {
                "name":"image_status",
                "description":"根据 image_generate 返回的 taskId 查询本会话图片生成结果。等待期间可间隔几秒查询，不会再次生成。",
                "inputSchema":{"type":"object","required":["taskId"],"additionalProperties":false,"properties":{"taskId":{"type":"string"}}}
            }
        ]}),
        "tools/call" => {
            let params = &msg["params"];
            let Some(name @ ("image_generate" | "image_status")) = params["name"].as_str() else {
                return error(-32602, "Unknown tool");
            };
            if !params["arguments"].is_object() {
                return error(-32602, "Expected arguments object");
            }
            bridge.call(name,&params["arguments"]).unwrap_or_else(|_|json!({
                "isError":true,"content":[{"type":"text","text":"无法确认生图请求结果，请查看生图广场，避免重复计费。"}]
            }))
        }
        _ => return error(-32601, "Method not found"),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}

impl Bridge {
    fn call(&self, name: &str, args: &Value) -> io::Result<Value> {
        let mut stream = TcpStream::connect(&self.socket)?;
        stream.set_read_timeout(Some(Duration::from_secs(35)))?;
        let request =
            json!({"connId":self.conn_id,"token":self.token,"kind":name,"arguments":args});
        writeln!(stream, "{request}")?;
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line)?;
        let mut reply: Value = serde_json::from_str(&line)?;
        if reply["ok"] != true {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "bridge rejected request",
            ));
        }
        Ok(reply["result"].take())
    }
}
