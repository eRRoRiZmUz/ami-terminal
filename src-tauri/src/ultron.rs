//! Runs a private copy of OpenUltron (github.com/codeWithNitish01/OpenUltron) with a
//! local Ollama model, and streams its answers to the HUD.
//!
//! Nothing leaves the computer: the server listens on 127.0.0.1 with a key made for this
//! run, cloud keys are not passed on, and the "simple" agent has no tools, so text in the
//! terminal can never make it run something.

use crate::platform::{command, home};
use crate::shell::ShellDir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};

const OLLAMA: &str = "127.0.0.1:11434";

/// Starts the server without its log of which apps the user has open (Windows).
const SERVE: &str = "from ultron.server import app_tracker; app_tracker._started = True; from ultron.cli import main; main()";

/// Settings of the user's own accounts and cloud services stay out of the server.
const PRIVATE: [&str; 6] = ["OPENJARVIS_", "ULTRON_", "OMNIROUTE_", "TELEGRAM_", "GMAIL_", "GOOGLE_"];

/// Newest model first, so `ollama pull <model>` is all it takes to switch.
/// Ollama's "cloud" models run on its servers, so they are never picked.
fn pick_model(tags: &Value) -> Option<String> {
    let names = tags["models"].as_array()?.iter().filter_map(|m| m["name"].as_str());
    names.into_iter().find(|n| !n.contains("cloud")).map(String::from)
}

struct Server {
    child: Child,
    /// Only set when Ami started Ollama itself.
    ollama: Option<Child>,
    port: u16,
    key: String,
}

#[derive(Default)]
pub struct Ultron {
    server: Mutex<Option<Server>>,
    /// Number of the latest question. An older one stops when this changes.
    turn: AtomicU32,
}

pub fn base() -> PathBuf {
    Path::new(&home()).join(".ami")
}

pub fn server_bin() -> PathBuf {
    let bin = if cfg!(windows) { ".venv/Scripts/python.exe" } else { ".venv/bin/python" };
    base().join("openultron").join(bin)
}

/// Apps opened from Finder don't get the shell's PATH, so look in the usual places.
fn ollama_bin() -> Option<PathBuf> {
    let mut places = vec![
        PathBuf::from("/opt/homebrew/bin/ollama"),
        PathBuf::from("/usr/local/bin/ollama"),
        PathBuf::from("/Applications/Ollama.app/Contents/Resources/ollama"),
    ];
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        places.push(Path::new(&local).join("Programs/Ollama/ollama.exe"));
    }
    places.into_iter().find(|p| p.is_file())
}

fn listening(addr: &str) -> bool {
    addr.parse().is_ok_and(|a| TcpStream::connect_timeout(&a, Duration::from_millis(300)).is_ok())
}

fn agent(read_timeout: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .proxy(None)
        .timeout_connect(Some(Duration::from_secs(2)))
        .timeout_per_read(Some(Duration::from_secs(read_timeout)))
        .build()
        .into()
}

fn get(url: &str, key: &str) -> Result<Value, String> {
    let mut res = agent(5).get(url).header("Authorization", format!("Bearer {key}")).call().map_err(|e| e.to_string())?;
    res.body_mut().read_json().map_err(|e| e.to_string())
}

/// Ask the process to stop, together with what it started (Ollama's model runner).
fn stop(mut child: Child) {
    let pid = child.id().to_string();
    let _ = if cfg!(windows) {
        command("taskkill").args(["/T", "/F", "/PID", &pid]).output()
    } else {
        command("/bin/kill").args(["-TERM", &pid]).output()
    };
    let until = Instant::now() + Duration::from_secs(3);
    while Instant::now() < until {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl Ultron {
    pub fn shutdown(&self) {
        self.turn.fetch_add(1, Ordering::SeqCst);
        if let Some(s) = self.server.lock().unwrap().take() {
            stop(s.child);
            if let Some(o) = s.ollama {
                stop(o);
            }
        }
    }

    fn address(&self) -> Option<(u16, String)> {
        self.server.lock().unwrap().as_ref().map(|s| (s.port, s.key.clone()))
    }
}

/// "missing" (not installed), "stopped", "starting", "ready" or "failed".
#[tauri::command(async)]
pub fn ultron_status(state: State<'_, Ultron>) -> &'static str {
    status(&state)
}

fn status(state: &Ultron) -> &'static str {
    if !server_bin().is_file() || ollama_bin().is_none() {
        return "missing";
    }
    let (port, key) = {
        let mut guard = state.server.lock().unwrap();
        let Some(s) = guard.as_mut() else { return "stopped" };
        if !matches!(s.child.try_wait(), Ok(None)) {
            return "failed";
        }
        (s.port, s.key.clone())
    };
    if get(&format!("http://127.0.0.1:{port}/health"), &key).is_ok() { "ready" } else { "starting" }
}

#[tauri::command(async)]
pub fn ultron_start(state: State<'_, Ultron>) -> Result<(), String> {
    start(&state)
}

fn start(state: &Ultron) -> Result<(), String> {
    let mut guard = state.server.lock().unwrap();
    let mut ollama = None;
    if let Some(mut s) = guard.take() {
        if matches!(s.child.try_wait(), Ok(None)) {
            *guard = Some(s);
            return Ok(());
        }
        ollama = s.ollama;
    }
    if !listening(OLLAMA) {
        let bin = ollama_bin().ok_or("Ollama is not installed")?;
        let child = command(&bin.to_string_lossy())
            .arg("serve")
            .env("OLLAMA_HOST", OLLAMA)
            .env("OLLAMA_KEEP_ALIVE", "1m") // gives about 4 GB back sooner; loading again takes 1.5 s
            .env("OLLAMA_NO_CLOUD", "1") // it would fetch a list of models from ollama.com
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        ollama = Some(child);
        let until = Instant::now() + Duration::from_secs(20);
        while !listening(OLLAMA) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    let started = spawn_server();
    match started {
        Ok((child, port, key)) => {
            *guard = Some(Server { child, ollama, port, key });
            Ok(())
        }
        Err(e) => {
            if let Some(o) = ollama {
                stop(o);
            }
            Err(e)
        }
    }
}

fn spawn_server() -> Result<(Child, u16, String), String> {
    let tags = get(&format!("http://{OLLAMA}/api/tags"), "")?;
    let model = pick_model(&tags).ok_or("Ollama has no model yet: run ollama pull qwen3.5:4b")?;

    let data = base().join("ultron-data");
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let config = data.join("config.toml");
    std::fs::write(&config, "[telemetry]\nenabled = false\n\n[analytics]\nenabled = false\n\n[agent]\ncontext_from_memory = false\n\n[speech]\nbackend = \"faster-whisper\"\nmodel = \"base.en\"\ndevice = \"cpu\"\ncompute_type = \"int8\"\n")
        .map_err(|e| e.to_string())?;
    let log = std::fs::File::create(data.join("server.log")).map_err(|e| e.to_string())?;

    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let key: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let port = TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map_err(|e| e.to_string())?.port();

    let mut cmd = command(&server_bin().to_string_lossy());
    for (name, _) in std::env::vars_os() {
        let n = name.to_string_lossy();
        if n.ends_with("_API_KEY") || PRIVATE.iter().any(|p| n.starts_with(p)) {
            cmd.env_remove(&name);
        }
    }
    let child = cmd
        .args(["-c", SERVE, "serve", "--host", "127.0.0.1", "--port", &port.to_string()])
        .args(["--engine", "ollama", "--agent", "simple", "--model", &model])
        .current_dir(&data)
        .env("OPENJARVIS_HOME", &data)
        .env("OPENJARVIS_CONFIG", &config)
        .env("OPENJARVIS_API_KEY", &key)
        .env("OLLAMA_HOST", format!("http://{OLLAMA}"))
        .env("ULTRON_BRIEF_TIME", "") // no daily brief: it could search the web
        .env("NIM_HOST", "http://127.0.0.1:9") // it would ask NVIDIA's server if it is up
        .env("HF_HOME", base().join("speech"))
        .env("HF_HUB_OFFLINE", "1") // the setup script downloaded the speech model
        .env("ULTRON_STT_HOTWORDS", "Ultron, git, npm, port, terminal")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok((child, port, key))
}

#[derive(Deserialize, Serialize)]
pub struct Message {
    role: String,
    content: String,
}

/// The text in one line of the server's event stream.
fn delta(line: &str) -> Option<String> {
    let v: Value = serde_json::from_str(line.strip_prefix("data: ")?).ok()?;
    v["choices"][0]["delta"]["content"].as_str().filter(|s| !s.is_empty()).map(String::from)
}

/// The command that installs OpenUltron, for the user to look at and run.
#[tauri::command]
pub fn ultron_setup(dir: State<'_, ShellDir>) -> String {
    if cfg!(windows) {
        let script = dir.0.join("ultron-setup.ps1").to_string_lossy().replace('\'', "''");
        format!("powershell -NoProfile -ExecutionPolicy Bypass -File '{script}'")
    } else {
        format!("sh '{}'", dir.0.join("ultron-setup.sh").to_string_lossy().replace('\'', r"'\''"))
    }
}

/// Stream an answer. Returns when it's complete or `ultron_cancel` was called.
#[tauri::command(async)]
pub fn ultron_ask(state: State<'_, Ultron>, messages: Vec<Message>, on_text: Channel<String>) -> Result<(), String> {
    ask(&state, messages, |text| on_text.send(text).map_err(|e| e.to_string()))
}

fn ask(state: &Ultron, messages: Vec<Message>, mut on_text: impl FnMut(String) -> Result<(), String>) -> Result<(), String> {
    let (port, key) = state.address().ok_or("Ultron is not running")?;
    let turn = state.turn.fetch_add(1, Ordering::SeqCst) + 1;
    let url = format!("http://127.0.0.1:{port}/v1");
    let models = get(&format!("{url}/models"), &key)?;
    let model = models["data"][0]["id"].as_str().ok_or("Ultron has no model")?;
    let body = json!({ "model": model, "messages": messages, "stream": true, "temperature": 0.3 });
    let res = agent(180)
        .post(format!("{url}/chat/completions"))
        .header("Authorization", format!("Bearer {key}"))
        .send_json(body)
        .map_err(|e| e.to_string())?;
    for line in BufReader::new(res.into_body().into_reader()).lines() {
        if state.turn.load(Ordering::SeqCst) != turn {
            break;
        }
        if let Some(text) = delta(&line.map_err(|e| e.to_string())?) {
            on_text(text)?;
        }
    }
    Ok(())
}

/// The text of a recording. The error "no-voice" means speech recognition isn't installed.
#[tauri::command(async)]
pub fn ultron_transcribe(state: State<'_, Ultron>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(clip) = request.body() else { return Err("no recording".into()) };
    let format = match request.headers().get("format").and_then(|f| f.to_str().ok()) {
        Some("webm") => "webm",
        _ => "mp4",
    };
    transcribe(&state, clip, format)
}

fn transcribe(state: &Ultron, clip: &[u8], format: &str) -> Result<String, String> {
    let answer = post_clips(state, "speech/transcribe", &[clip], format).map_err(|e| match e.as_str() {
        "501" => "no-voice".into(),
        _ => e,
    })?;
    if answer["ignored"].is_string() {
        return Err("other-voice".into());
    }
    Ok(answer["text"].as_str().unwrap_or_default().trim().to_string())
}

/// Send recordings to the server as a form. An error answer is returned as its status number.
fn post_clips(state: &Ultron, path: &str, clips: &[&[u8]], format: &str) -> Result<Value, String> {
    let (port, key) = state.address().ok_or("Ultron is not running")?;
    let edge = format!("ami-{}", &key[..24]);
    let mut body = format!("--{edge}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\nen\r\n").into_bytes();
    for (i, clip) in clips.iter().enumerate() {
        // The first one is "file", the name that speech recognition looks for.
        let name = if i == 0 { "file".into() } else { format!("file{i}") };
        body.extend_from_slice(
            format!(
                "--{edge}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"clip.{format}\"\r\n\
                 Content-Type: application/octet-stream\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(clip);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{edge}--\r\n").as_bytes());
    let mut res = agent(150)
        .post(format!("http://127.0.0.1:{port}/v1/{path}"))
        .header("Authorization", format!("Bearer {key}"))
        .header("Content-Type", format!("multipart/form-data; boundary={edge}"))
        .send(&body[..])
        .map_err(|e| if let ureq::Error::StatusCode(code) = e { code.to_string() } else { e.to_string() })?;
    res.body_mut().read_json().map_err(|e| e.to_string())
}

/// The voiceprint of the user. While it exists, the server ignores other voices.
fn voiceprint() -> PathBuf {
    base().join("ultron-data/voiceid/owner.npy")
}

#[tauri::command(async)]
pub fn ultron_knows_voice() -> bool {
    voiceprint().is_file()
}

/// Cut one block of bytes into recordings of the given sizes.
fn split_clips<'a>(mut all: &'a [u8], sizes: &str) -> Option<Vec<&'a [u8]>> {
    let mut clips = Vec::new();
    for size in sizes.split(',') {
        let (clip, rest) = all.split_at_checked(size.parse().ok()?)?;
        clips.push(clip);
        all = rest;
    }
    all.is_empty().then_some(clips)
}

/// Learn the user's voice from three recordings. The error "short" asks for longer ones.
#[tauri::command(async)]
pub fn ultron_learn_voice(state: State<'_, Ultron>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(all) = request.body() else { return Err("no recording".into()) };
    let header = |name: &str| request.headers().get(name).and_then(|h| h.to_str().ok()).unwrap_or_default();
    let clips = split_clips(all, header("sizes")).ok_or("bad recording")?;
    learn(&state, &clips, if header("format") == "webm" { "webm" } else { "mp4" })
}

fn learn(state: &Ultron, clips: &[&[u8]], format: &str) -> Result<(), String> {
    match post_clips(state, "ultron/voice", clips, format) {
        Ok(_) => Ok(()),
        Err(e) if e == "400" => Err("short".into()),
        // Speech recognition or the voice model is not installed.
        Err(e) if e == "500" || e == "503" => Err("no-voice".into()),
        Err(e) => Err(e),
    }
}

#[tauri::command(async)]
pub fn ultron_forget_voice(state: State<'_, Ultron>) -> Result<(), String> {
    forget(&state)
}

fn forget(state: &Ultron) -> Result<(), String> {
    // A running server also remembers the voiceprint, so it has to delete it itself.
    if let Some((port, key)) = state.address() {
        let url = format!("http://127.0.0.1:{port}/v1/ultron/voice");
        let _ = agent(5).delete(url).header("Authorization", format!("Bearer {key}")).call();
    }
    match std::fs::remove_file(voiceprint()) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub fn ultron_cancel(state: State<'_, Ultron>) {
    state.turn.fetch_add(1, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs OpenUltron and a model: cargo test real_answer -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_answer() {
        let u = Ultron::default();
        let began = Instant::now();
        start(&u).unwrap();
        while status(&u) == "starting" && began.elapsed() < Duration::from_secs(90) {
            std::thread::sleep(Duration::from_millis(300));
        }
        assert_eq!(status(&u), "ready");
        println!("ready after {:?}", began.elapsed());
        let question = std::env::var("ASK").unwrap_or("Which command lists files? Put it in a ```sh block.".into());
        let mut parts = Vec::new();
        ask(&u, vec![Message { role: "user".into(), content: question }], |t| {
            parts.push(t);
            Ok(())
        })
        .unwrap();
        println!("{} parts, {:?}\n{}", parts.len(), began.elapsed(), parts.concat());
        assert!(!parts.is_empty());
        let port = u.address().unwrap().0;
        u.shutdown();
        assert!(!listening(&format!("127.0.0.1:{port}")));
    }

    /// Ultron's own voice asks something, and speech recognition reads it back.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn hears_speech() {
        let u = Ultron::default();
        start(&u).unwrap();
        let began = Instant::now();
        while status(&u) == "starting" && began.elapsed() < Duration::from_secs(90) {
            std::thread::sleep(Duration::from_millis(300));
        }
        let clip = crate::speech::wav("Ultron, why is port 3000 busy?").unwrap();
        let began = Instant::now();
        let text = transcribe(&u, &clip, "wav");
        println!("{text:?} in {:?}", began.elapsed());
        u.shutdown();
        let text = text.unwrap().to_lowercase();
        assert!(text.contains("ultron") && text.contains("port"));
    }

    /// Learns one system voice, then hears it and another one.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn knows_owner() {
        assert!(!voiceprint().is_file(), "a real voice is saved here, this test would delete it");
        let say = |voice: &str, text: &str| {
            let path = std::env::temp_dir().join(format!("ami-test-{}-{voice}.wav", std::process::id()));
            let out = path.to_string_lossy().to_string();
            let ok = command("/usr/bin/say").args(["-v", voice, "--file-format=WAVE", "--data-format=LEI16@22050", "-o", &out, text]).status();
            assert!(ok.unwrap().success());
            let sound = std::fs::read(&path).unwrap();
            let _ = std::fs::remove_file(&path);
            sound
        };
        let u = Ultron::default();
        start(&u).unwrap();
        let began = Instant::now();
        while status(&u) == "starting" && began.elapsed() < Duration::from_secs(90) {
            std::thread::sleep(Duration::from_millis(300));
        }
        let lines = ["Ultron, why did my last command fail?", "Ultron, show me the biggest files here.", "Ultron, which program is using port three thousand?"];
        let clips: Vec<Vec<u8>> = lines.iter().map(|l| say("Daniel", l)).collect();
        let learned = learn(&u, &clips.iter().map(|c| &c[..]).collect::<Vec<_>>(), "wav");
        let question = "Ultron, how do I list the hidden files in this folder?";
        let same = transcribe(&u, &say("Daniel", question), "wav");
        let other = transcribe(&u, &say("Samantha", question), "wav");
        let forgot = forget(&u);
        let after = transcribe(&u, &say("Samantha", question), "wav");
        u.shutdown();
        println!("learned {learned:?}, same {same:?}, other {other:?}, after forgetting {after:?}");
        learned.unwrap();
        forgot.unwrap();
        assert!(same.unwrap().to_lowercase().contains("hidden"));
        assert_eq!(other, Err("other-voice".into()));
        assert!(after.unwrap().to_lowercase().contains("hidden"));
        assert!(!voiceprint().is_file());
    }

    #[test]
    fn clip_sizes() {
        assert_eq!(split_clips(b"aabccc", "2,1,3"), Some(vec![&b"aa"[..], b"b", b"ccc"]));
        assert_eq!(split_clips(b"aab", "2,2"), None);
        assert_eq!(split_clips(b"aab", "2"), None);
        assert_eq!(split_clips(b"aab", ""), None);
    }

    #[test]
    fn local_model_only() {
        let tags = json!({ "models": [{ "name": "big:cloud" }, { "name": "qwen3.5:4b" }] });
        assert_eq!(pick_model(&tags).as_deref(), Some("qwen3.5:4b"));
        assert_eq!(pick_model(&json!({ "models": [] })), None);
    }

    #[test]
    fn stream_lines() {
        assert_eq!(delta(r#"data: {"choices":[{"delta":{"content":"hi"}}]}"#).as_deref(), Some("hi"));
        assert_eq!(delta(r#"data: {"choices":[{"delta":{},"finish_reason":"stop"}]}"#), None);
        assert_eq!(delta("data: [DONE]"), None);
        assert_eq!(delta(""), None);
    }
}
