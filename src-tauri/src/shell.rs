//! Which shell to start and with what environment, and small file questions from the UI.

use crate::platform::{home, slashes};
use portable_pty::CommandBuilder;
use std::path::{Path, PathBuf};

/// The bundled `shell` folder.
pub struct ShellDir(pub PathBuf);

/// Marks another terminal or editor leaves for its own shells. A shell that inherits them
/// would think it runs inside that program.
const FOREIGN: [&str; 16] = [
    "TERM_", "ITERM_", "LC_TERMINAL", "KITTY_", "GHOSTTY_", "WEZTERM_", "ALACRITTY_", "WT_", "VSCODE_", "TMUX",
    "STY", "ELECTRON_", "CLAUDE", "npm_", "__CFBundleIdentifier", "SHLVL",
];

fn is_foreign(name: &str) -> bool {
    FOREIGN.iter().any(|p| name.starts_with(p))
}

/// PowerShell, with Ami's marks added after the user's profile. The text of the script is run,
/// not the file, because Windows doesn't run script files unless the user allowed that.
#[cfg(windows)]
fn program(scripts: &Path) -> CommandBuilder {
    let installed = std::env::var_os("ProgramFiles").map(|p| Path::new(&p).join("PowerShell/7"));
    let path = std::env::var_os("PATH").unwrap_or_default();
    let pwsh = std::env::split_paths(&path).chain(installed).map(|d| d.join("pwsh.exe")).find(|p| p.is_file());
    let mut c = CommandBuilder::new(pwsh.unwrap_or_else(|| "powershell.exe".into()));
    let script = scripts.join("ami.ps1").to_string_lossy().replace('\'', "''");
    c.args(["-NoLogo", "-NoExit", "-Command"]);
    c.arg(format!("Invoke-Expression (Get-Content -Raw -Encoding UTF8 -LiteralPath '{script}')"));
    c
}

/// The user's own shell as a login shell, like every macOS terminal does. zsh and bash also get
/// Ami's marks; the scripts load the user's own files first.
#[cfg(not(windows))]
fn program(scripts: &Path) -> CommandBuilder {
    let mut c = CommandBuilder::new_default_prog();
    let shell = c.get_shell();
    match Path::new(&shell).file_name().and_then(|n| n.to_str()) {
        Some("zsh") if scripts.join("zsh/.zshenv").is_file() => {
            if let Some(own) = std::env::var_os("ZDOTDIR") {
                c.env("AMI_ZDOTDIR", own);
            }
            c.env("ZDOTDIR", scripts.join("zsh"));
        }
        Some("bash") if scripts.join("ami.bash").is_file() => {
            c = CommandBuilder::new(&shell);
            c.arg("--rcfile");
            c.arg(scripts.join("ami.bash"));
            c.arg("-i");
        }
        _ => {}
    }
    c
}

pub fn build(cwd: &str, scripts: &Path) -> CommandBuilder {
    let mut c = program(scripts);
    let foreign: Vec<String> = c.iter_full_env_as_str().map(|(k, _)| k.to_string()).filter(|k| is_foreign(k)).collect();
    foreign.iter().for_each(|k| c.env_remove(k));
    c.env("TERM", "xterm-256color");
    c.env("COLORTERM", "truecolor");
    c.env("TERM_PROGRAM", "Ami");
    c.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    // Apps opened from Finder get no locale, and zsh then breaks Cyrillic input.
    if cfg!(unix) && ["LC_ALL", "LC_CTYPE", "LANG"].iter().all(|k| c.get_env(k).is_none()) {
        c.env("LANG", "en_US.UTF-8");
    }
    // Many installers, also those of the coding assistants, put programs here without adding it to PATH.
    let own = Path::new(&home()).join(".local/bin");
    let path = c.get_env("PATH").map(|p| p.to_os_string()).unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    if !dirs.contains(&own) {
        dirs.push(own);
        if let Ok(all) = std::env::join_paths(dirs) {
            c.env("PATH", all);
        }
    }
    // A folder that was deleted since last time would make the shell fail to start.
    c.cwd(if Path::new(cwd).is_dir() { cwd.to_string() } else { home() });
    c
}

#[tauri::command(async)]
pub fn path_kind(path: String) -> Option<&'static str> {
    let meta = std::fs::metadata(path).ok()?;
    Some(if meta.is_dir() { "dir" } else { "file" })
}

#[tauri::command(async)]
pub fn package_scripts(cwd: String) -> Vec<String> {
    let read = || {
        let text = std::fs::read_to_string(Path::new(&cwd).join("package.json")).ok()?;
        let json: serde_json::Value = serde_json::from_str(&text).ok()?;
        Some(json["scripts"].as_object()?.keys().cloned().collect())
    };
    read().unwrap_or_default()
}

#[tauri::command(async)]
pub fn git_branches(cwd: String) -> Vec<String> {
    let args = ["for-each-ref", "--sort=-committerdate", "--count=500", "--format=%(refname:short)", "refs/heads"];
    let out = crate::platform::command("git").args(args).current_dir(cwd).output().map(|o| o.stdout).unwrap_or_default();
    String::from_utf8_lossy(&out).lines().map(String::from).collect()
}

/// Names in a folder; folders end with "/".
#[tauri::command(async)]
pub fn folder_names(dir: String) -> Vec<String> {
    let Ok(all) = std::fs::read_dir(dir) else { return Vec::new() };
    let name = |e: std::fs::DirEntry| Some(e.file_name().to_str()?.to_string() + if e.path().is_dir() { "/" } else { "" });
    let mut names: Vec<String> = all.flatten().take(5000).filter_map(name).collect();
    names.sort();
    names
}

/// The end of the shell's own history file is enough for suggestions.
const HISTORY_BYTES: u64 = 1024 * 1024;

/// Commands of the shell's history file, oldest first.
#[tauri::command(async)]
pub fn shell_history(shell: String, path: String) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let read = || {
        let mut file = std::fs::File::open(&path).ok()?;
        let skip = file.metadata().ok()?.len().saturating_sub(HISTORY_BYTES);
        file.seek(SeekFrom::Start(skip)).ok()?;
        let mut bytes = Vec::new();
        file.take(HISTORY_BYTES).read_to_end(&mut bytes).ok()?;
        // The first line may be cut in the middle.
        let from = if skip > 0 { bytes.iter().position(|b| *b == b'\n')? + 1 } else { 0 };
        Some(parse_history(&shell, &bytes[from..]))
    };
    read().unwrap_or_default()
}

/// Commands of several lines are left out: they can't be shown behind the cursor.
fn parse_history(shell: &str, bytes: &[u8]) -> Vec<String> {
    let (bytes, more) = match shell {
        "zsh" => (unmetafy(bytes), '\\'),
        "bash" => (bytes.to_vec(), '\0'),
        _ => (bytes.to_vec(), '`'),
    };
    let mut commands = Vec::new();
    let mut inside = false; // of a command with several lines
    for line in String::from_utf8_lossy(&bytes).lines() {
        let goes_on = line.ends_with(more);
        let mut text = line;
        if shell == "zsh" {
            // With EXTENDED_HISTORY a line is ": <start>:<seconds>;<command>".
            let extended = text.strip_prefix(": ").and_then(|t| t.split_once(';'));
            text = extended.filter(|(t, _)| t.bytes().all(|b| b.is_ascii_digit() || b == b':')).map_or(text, |(_, cmd)| cmd);
        }
        let time = shell == "bash" && text.strip_prefix('#').is_some_and(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()));
        if !inside && !goes_on && !time && !text.trim().is_empty() && !text.contains(char::REPLACEMENT_CHARACTER) {
            commands.push(text.trim_end().to_string());
        }
        inside = goes_on;
    }
    commands
}

/// zsh writes some bytes as 0x83 followed by the byte with bit 5 flipped, also parts of Cyrillic letters.
fn unmetafy(bytes: &[u8]) -> Vec<u8> {
    let mut all = bytes.iter();
    std::iter::from_fn(|| all.next().map(|b| if *b == 0x83 { all.next().map_or(0, |next| next ^ 32) } else { *b })).collect()
}

/// Links can come from any program's output, so only web addresses are opened, written out in full.
fn web(url: &str) -> Option<String> {
    let url = tauri::Url::parse(url).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.has_host()).then(|| url.into())
}

#[tauri::command(async)]
pub fn open_external(url: String) -> Result<(), String> {
    crate::platform::open(&web(&url).ok_or("not a web link")?)
}

/// Where a running process is, or None when the system doesn't tell.
pub fn cwd_of(p: &sysinfo::Process) -> Option<String> {
    p.cwd().map(|c| slashes(c.to_string_lossy())).filter(|c| !c.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreign_marks() {
        assert!(is_foreign("VSCODE_IPC_HOOK") && is_foreign("TMUX_PANE") && is_foreign("TERM_SESSION_ID"));
        assert!(!is_foreign("PATH") && !is_foreign("TERM") && !is_foreign("HOME") && !is_foreign("SSH_AUTH_SOCK"));
    }

    #[test]
    fn missing_folder_becomes_home() {
        let c = build("/no/such/folder", Path::new("/no/scripts"));
        assert_eq!(c.get_cwd().unwrap().to_string_lossy(), home());
        assert_eq!(c.get_env("TERM_PROGRAM").unwrap(), "Ami");
        let path = c.get_env("PATH").unwrap().to_os_string();
        assert!(std::env::split_paths(&path).any(|d| d == Path::new(&home()).join(".local/bin")));
    }

    #[test]
    fn history_files() {
        // zsh writes the letters Р and Ѓ like this. With and without EXTENDED_HISTORY.
        let zsh = b": 1700000000:0;ls -la\necho \xd0\x83\x80 \xd0\x83\xa3\necho 'a\\\nb'\n: >x; echo 5\n";
        assert_eq!(parse_history("zsh", zsh), ["ls -la", "echo Р Ѓ", ": >x; echo 5"]);
        assert_eq!(parse_history("bash", b"#1700000000\ngit status\n\n# note\n"), ["git status", "# note"]);
        assert_eq!(parse_history("PowerShell", "foo `\nbar\ngci Ү\r\n".as_bytes()), ["gci Ү"]);
    }

    #[test]
    fn only_web_links() {
        assert_eq!(web("HTTP://localhost:3000").as_deref(), Some("http://localhost:3000/"));
        assert_eq!(web("https://ami.mn/a \"&calc").as_deref(), Some("https://ami.mn/a%20%22&calc"));
        for bad in ["file:///etc/passwd", "/Applications/Calculator.app", "javascript:alert(1)", "mailto:a@b.mn", "-a Calculator", "https://", ""] {
            assert_eq!(web(bad), None, "{bad}");
        }
    }
}
