//! Quick chat. Replies stream to the chat page as "chat" events: {id, delta}, then {id, done} or {id, error}.
//!
//! A Claude or ChatGPT subscription can only be used through the vendors' own command-line tools,
//! so those two run `claude` and `codex` (signed in once by the user). Grok, and Claude or OpenAI
//! billed by the token, go straight to the providers' APIs with a key kept encrypted on this PC.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

/// The reply currently allowed to keep streaming; a new message or Stop replaces it.
static CURRENT: Mutex<String> = Mutex::new(String::new());

fn live(id: &str) -> bool { *CURRENT.lock().unwrap() == id }

pub fn stop() { CURRENT.lock().unwrap().clear(); }

pub fn send(id: String, provider: String, model: String, messages: Vec<Value>, key: impl Fn(&str) -> Option<String>, emit: impl Fn(Value)) {
    *CURRENT.lock().unwrap() = id.clone();
    let delta = |t: &str| if !t.is_empty() { emit(json!({ "id": id, "delta": t })) };
    // Model names reach a command line, so only plain names are passed on.
    let model = if model.chars().all(|c| c.is_ascii_alphanumeric() || "._:-".contains(c)) { model } else { String::new() };
    let result = match provider.as_str() {
        "claude-cli" => claude_cli(&id, &model, &messages, &delta),
        "codex-cli" => codex_cli(&id, &model, &messages, &delta),
        "anthropic" => match key("chat.anthropic") {
            Some(k) => anthropic(&id, &k, if model.is_empty() { "claude-sonnet-4-5" } else { &model }, &messages, &delta),
            None => Err("Add your Anthropic API key".into()),
        },
        "openai" | "xai" => {
            let (url, name, default) = if provider == "openai" { ("https://api.openai.com/v1/chat/completions", "chat.openai", "gpt-5-mini") } else { ("https://api.x.ai/v1/chat/completions", "chat.xai", "grok-4") };
            match key(name) {
                Some(k) => openai_style(&id, url, &k, if model.is_empty() { default } else { &model }, &messages, &delta),
                None => Err(format!("Add your {} API key", if provider == "openai" { "OpenAI" } else { "xAI" })),
            }
        }
        _ => Err(format!("Unknown provider {provider}")),
    };
    match result {
        Ok(()) => emit(json!({ "id": id, "done": true })),
        Err(e) => emit(json!({ "id": id, "error": e })),
    }
    if live(&id) { stop(); }
}

/// The conversation as one prompt, for the command-line tools, which take a single message.
fn transcript(messages: &[Value]) -> String {
    if messages.len() == 1 { return messages[0]["content"].as_str().unwrap_or("").to_string(); }
    let mut out = String::from("Our conversation so far:\n\n");
    for m in messages {
        let who = if m["role"] == "assistant" { "You" } else { "Me" };
        out += &format!("{who}: {}\n\n", m["content"].as_str().unwrap_or(""));
    }
    out + "Reply to my last message."
}

/// Runs one of the vendor tools through cmd (they are often installed as .cmd scripts), with the
/// prompt on standard input, in a folder of its own so it never works on the user's files.
fn run_tool(args: &[&str], prompt: &str) -> Result<std::process::Child, String> {
    let dir = std::env::temp_dir().join("casement-chat");
    let _ = std::fs::create_dir_all(&dir);
    let mut cmd = Command::new("cmd");
    cmd.arg("/C").args(args).current_dir(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000 /* CREATE_NO_WINDOW */); }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().unwrap();
    let prompt = prompt.to_string();
    std::thread::spawn(move || { let _ = stdin.write_all(prompt.as_bytes()); });
    Ok(child)
}

/// Reads a tool's JSON lines until it ends or the reply is stopped; on a failure with nothing
/// said, reports what the tool printed.
fn read_tool(id: &str, mut child: std::process::Child, missing: &str, mut line: impl FnMut(&Value) -> Result<bool, String>) -> Result<(), String> {
    let mut said = false;
    let mut err = child.stderr.take().unwrap();
    let errors = std::thread::spawn(move || { let mut s = String::new(); let _ = err.read_to_string(&mut s); s });
    for l in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        if !live(id) { let _ = child.kill(); return Ok(()); }
        if let Ok(v) = serde_json::from_str::<Value>(&l) { said |= line(&v)?; }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let stderr = errors.join().unwrap_or_default();
    if !status.success() && !said {
        if stderr.contains("is not recognized") { return Err(missing.into()); }
        return Err(stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("The tool stopped without replying").trim().to_string());
    }
    Ok(())
}

fn claude_cli(id: &str, model: &str, messages: &[Value], delta: &dyn Fn(&str)) -> Result<(), String> {
    let mut args = vec!["claude", "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
    if !model.is_empty() { args.extend(["--model", model]); }
    let child = run_tool(&args, &transcript(messages))?;
    let mut streamed = false;
    read_tool(id, child, "Claude Code isn't installed. Install it from claude.com/code and sign in once with your Claude plan.", |v| {
        if v["type"] == "stream_event" && v["event"]["delta"]["type"] == "text_delta" {
            streamed = true;
            delta(v["event"]["delta"]["text"].as_str().unwrap_or(""));
            return Ok(true);
        }
        if v["type"] == "result" {
            let text = v["result"].as_str().unwrap_or("");
            if v["is_error"] == true { return Err(if text.is_empty() { "Claude Code failed".into() } else { text.into() }); }
            if !streamed { delta(text); }
            return Ok(true);
        }
        Ok(false)
    })
}

fn codex_cli(id: &str, model: &str, messages: &[Value], delta: &dyn Fn(&str)) -> Result<(), String> {
    let mut args = vec!["codex", "exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only"];
    if !model.is_empty() { args.extend(["--model", model]); }
    args.push("-");
    let child = run_tool(&args, &transcript(messages))?;
    read_tool(id, child, "Codex isn't installed. Install it (npm i -g @openai/codex) and run codex once to sign in with ChatGPT.", |v| {
        // Codex gives whole messages rather than pieces.
        if v["type"] == "item.completed" && v["item"]["type"] == "agent_message" {
            delta(v["item"]["text"].as_str().unwrap_or(""));
            return Ok(true);
        }
        if v["type"] == "error" || v["type"] == "turn.failed" {
            let m = v["message"].as_str().or(v["error"]["message"].as_str()).unwrap_or("Codex failed");
            return Err(m.into());
        }
        Ok(false)
    })
}

fn agent() -> ureq::Agent {
    let mut b = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(120)).user_agent("Casement/0.2 (open source Windows bar)");
    if let Ok(tls) = native_tls::TlsConnector::new() { b = b.tls_connector(std::sync::Arc::new(tls)); }
    b.build()
}

/// Sends a streaming request and passes each server-sent event's data to `event`.
fn stream(id: &str, req: ureq::Request, body: Value, mut event: impl FnMut(&Value) -> Result<(), String>) -> Result<(), String> {
    let res = match req.set("content-type", "application/json").send_json(body) {
        Ok(r) => r,
        Err(ureq::Error::Status(code, r)) => {
            let v: Value = r.into_json().unwrap_or(Value::Null);
            let msg = v["error"]["message"].as_str().or(v["error"].as_str()).map(str::to_string).unwrap_or_else(|| format!("HTTP {code}"));
            return Err(msg);
        }
        Err(e) => return Err(e.to_string()),
    };
    for line in BufReader::new(res.into_reader()).lines().map_while(Result::ok) {
        if !live(id) { break; }
        let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue };
        if data == "[DONE]" { break; }
        if let Ok(v) = serde_json::from_str::<Value>(data) { event(&v)?; }
    }
    Ok(())
}

fn openai_style(id: &str, url: &str, key: &str, model: &str, messages: &[Value], delta: &dyn Fn(&str)) -> Result<(), String> {
    let req = agent().post(url).set("authorization", &format!("Bearer {key}"));
    stream(id, req, json!({ "model": model, "messages": messages, "stream": true }), |v| {
        if let Some(e) = v["error"]["message"].as_str() { return Err(e.into()); }
        delta(v["choices"][0]["delta"]["content"].as_str().unwrap_or(""));
        Ok(())
    })
}

fn anthropic(id: &str, key: &str, model: &str, messages: &[Value], delta: &dyn Fn(&str)) -> Result<(), String> {
    let req = agent().post("https://api.anthropic.com/v1/messages").set("x-api-key", key).set("anthropic-version", "2023-06-01");
    stream(id, req, json!({ "model": model, "max_tokens": 4096, "messages": messages, "stream": true }), |v| {
        if v["type"] == "error" { return Err(v["error"]["message"].as_str().unwrap_or("Anthropic error").into()); }
        if v["type"] == "content_block_delta" { delta(v["delta"]["text"].as_str().unwrap_or("")); }
        Ok(())
    })
}
