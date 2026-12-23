//! Ultron's voice: the Kokoro model, or the system's own voice while Kokoro isn't installed.
//! Both run on this computer.

use crate::platform::command;
use crate::ultron::{base, server_bin};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

const MAX_CHARS: usize = 1500;

/// Text goes in through stdin, never through the command line.
fn run(program: &str, args: &[&str], text: &str) -> Result<(), String> {
    let mut child = command(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    child.stdin.take().ok_or("no stdin")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    let status = child.wait().map_err(|e| e.to_string())?;
    status.success().then_some(()).ok_or_else(|| format!("{program} failed"))
}

#[cfg(not(windows))]
fn synth(text: &str, out: &Path) -> Result<(), String> {
    let out = out.to_string_lossy();
    let format = ["--file-format=WAVE", "--data-format=LEI16@22050", "-f", "-", "-o", &out];
    // Daniel comes with macOS, but it can be removed: then the default voice speaks.
    let daniel = [&["-v", "Daniel"][..], &format[..]].concat();
    run("/usr/bin/say", &daniel, text).or_else(|_| run("/usr/bin/say", &format, text))
}

#[cfg(windows)]
fn synth(text: &str, out: &Path) -> Result<(), String> {
    let script = format!(
        "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Speech; \
         $in = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8); \
         $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
         try {{ $s.SelectVoiceByHints('Male') }} catch {{ }}; \
         $s.SetOutputToWaveFile('{}'); $s.Speak($in.ReadToEnd()); $s.Dispose()",
        out.to_string_lossy().replace('\'', "''")
    );
    run("powershell", &["-NoProfile", "-NonInteractive", "-Command", &script], text)
}

/// The running voice model. It ends by itself when its input closes, so also when Ami quits.
struct Kokoro {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Drop for Kokoro {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Kokoro {
    /// None when the voice isn't installed.
    fn start() -> Option<Kokoro> {
        let dir = base().join("speech/kokoro");
        let (model, voices) = (dir.join("kokoro-v1.0.onnx"), dir.join("voices-v1.0.bin"));
        if !model.is_file() || !voices.is_file() {
            return None;
        }
        let mut child = command(&server_bin().to_string_lossy())
            .args(["-c", include_str!("../shell/voice.py")])
            .args([model, voices])
            .env("PYTHONUTF8", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let (input, output) = (child.stdin.take()?, BufReader::new(child.stdout.take()?));
        Some(Kokoro { child, input, output })
    }

    fn say(&mut self, text: &str) -> Option<Vec<u8>> {
        writeln!(self.input, "{}", serde_json::to_string(text).ok()?).ok()?;
        let mut size = String::new();
        self.output.read_line(&mut size).ok()?;
        let mut sound = vec![0; size.trim().parse().ok()?];
        self.output.read_exact(&mut sound).ok()?;
        (!sound.is_empty()).then_some(sound)
    }
}

fn kokoro(text: &str) -> Option<Vec<u8>> {
    static RUNNING: Mutex<Option<Kokoro>> = Mutex::new(None);
    let mut running = RUNNING.lock().ok()?;
    // It stops after a few quiet minutes: then start it again.
    if let Some(sound) = running.as_mut().and_then(|k| k.say(text)) {
        return Some(sound);
    }
    *running = Kokoro::start();
    let sound = running.as_mut()?.say(text);
    if sound.is_none() {
        *running = None;
    }
    sound
}

pub fn wav(text: &str) -> Result<Vec<u8>, String> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    // [[ ]] would be commands to macOS's voice.
    let text: String = text.replace("[[", " ").chars().take(MAX_CHARS).collect();
    if let Some(sound) = kokoro(&text) {
        return Ok(sound);
    }
    let name = format!("ami-voice-{}-{}.wav", std::process::id(), COUNT.fetch_add(1, Ordering::SeqCst));
    let path = std::env::temp_dir().join(name);
    let sound = synth(&text, &path).and_then(|_| std::fs::read(&path).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&path);
    sound
}

/// `text` spoken, as a WAV file.
#[tauri::command(async)]
pub fn speak(text: String) -> Result<tauri::ipc::Response, String> {
    wav(&text).map(tauri::ipc::Response::new)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    #[test]
    fn speaks() {
        let sound = super::wav("-v Port 3000 is \"busy\" $(id) [[slnc 9000]].").unwrap();
        assert_eq!(&sound[..4], b"RIFF");
        // More than half a second, and the pause command was not obeyed.
        assert!((22_050..22_050 * 2 * 8).contains(&sound.len()), "{}", sound.len());
    }
}
