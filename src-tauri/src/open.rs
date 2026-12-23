//! Files and folders: paths pressed in the terminal, and what Finder or Explorer hands to the app.
//! Terminal output is untrusted, so nothing here ever runs a file.

use crate::platform::{self, home, slashes};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

/// Opened in their own app. Everything else is only shown in its folder: on one of the two
/// systems a script, installer, shortcut or disk image starts something when it is opened.
const DOCUMENTS: &str = "txt md markdown log json jsonc yaml yml toml csv tsv xml html htm css scss less ts tsx jsx \
    rs go c h cc cpp hpp swift kt java sql graphql proto vue svelte diff patch png jpg jpeg gif webp bmp ico svg heic \
    tif tiff pdf mp3 wav m4a mp4 mov webm docx xlsx pptx odt ods odp";

fn is_document(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path.metadata().map_or(true, |m| m.permissions().mode() & 0o111 != 0) {
            return false;
        }
    }
    let kind = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
    path.is_file() && DOCUMENTS.split_whitespace().any(|d| d == kind)
}

/// Windows would sign in to another computer just to check that "\\host\file" exists,
/// and a colon after the drive letter names a hidden part of a file.
fn is_strange_on_windows(text: &str) -> bool {
    let slash = |c| c == '\\' || c == '/';
    text.starts_with(slash) && text[1..].starts_with(slash) || text.chars().skip(2).any(|c| c == ':')
}

/// The real file or folder that `text` names, links followed. "a.ts:12:5" is a place in a.ts.
fn resolve(cwd: &str, text: &str) -> Option<PathBuf> {
    if text.is_empty() || text.len() > 4096 || text.chars().any(char::is_control) {
        return None;
    }
    let find = |name: &str| {
        if cfg!(windows) && is_strange_on_windows(name) {
            return None;
        }
        let path = match name.strip_prefix("~/") {
            Some(rest) => Path::new(&home()).join(rest),
            None => Path::new(cwd).join(name),
        };
        path.is_absolute().then(|| path.canonicalize().ok()).flatten()
    };
    let mut name = text;
    for _ in 0..2 {
        if let Some(path) = find(name) {
            return Some(path);
        }
        let (before, number) = name.rsplit_once(':')?;
        if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        name = before;
    }
    find(name)
}

/// Which of the texts name something that exists.
#[tauri::command(async)]
pub fn paths_exist(cwd: String, texts: Vec<String>) -> Vec<bool> {
    texts.iter().map(|t| resolve(&cwd, t).is_some()).collect()
}

#[tauri::command(async)]
pub fn open_path(cwd: String, text: String) -> Result<(), String> {
    let path = resolve(&cwd, &text).ok_or("no such file")?;
    let name = path.to_str().ok_or("not a readable name")?;
    // Windows gives "\\?\C:\file", which Explorer doesn't take.
    let name = if cfg!(windows) { name.replacen(r"\\?\UNC\", r"\\", 1).replacen(r"\\?\", "", 1) } else { name.into() };
    if is_document(&path) { platform::open(&name) } else { platform::reveal(&name) }
}

/// A new tab in `dir`; a file waits in its command line.
#[derive(Debug, PartialEq, Serialize)]
pub struct Target {
    dir: String,
    file: Option<String>,
}

fn target(path: &Path) -> Option<Target> {
    let name = |p: &Path| p.to_str().map(slashes);
    if path.is_dir() {
        return Some(Target { dir: name(path)?, file: None });
    }
    path.is_file().then_some(())?;
    Some(Target { dir: name(path.parent()?)?, file: Some(name(path)?) })
}

/// Waits until the page asks: at a cold start the files come before it is there.
#[derive(Default)]
pub struct Opened(Mutex<Vec<Target>>);

pub fn hand_over(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    app.state::<Opened>().0.lock().unwrap().extend(paths.into_iter().filter_map(|p| target(&p)));
    let _ = app.emit("opened", ());
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize().and_then(|_| w.set_focus());
    }
}

#[tauri::command]
pub fn take_opened(opened: State<'_, Opened>) -> Vec<Target> {
    std::mem::take(&mut opened.0.lock().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_in_output() {
        let dir = std::env::temp_dir().join(format!("ami-open-{}", std::process::id())).join("Миний төсөл");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        for name in ["src/a.ts", "run.command", "run.sh", "x.webloc", "LICENSE", "зураг.PNG"] {
            std::fs::write(dir.join(name), "").unwrap();
        }
        let dir = dir.canonicalize().unwrap();
        let cwd = dir.to_str().unwrap();
        for text in ["src/a.ts", "./src/a.ts:12", "src/a.ts:12:5", "src/../src/a.ts"] {
            assert_eq!(resolve(cwd, text), Some(dir.join("src/a.ts")), "{text}");
        }
        // The long form of Windows paths is never printed in a terminal, and it is refused.
        let printed = dir.join("src").to_str().unwrap().replacen(r"\\?\", "", 1);
        assert_eq!(resolve("/", &printed), Some(dir.join("src")));
        for text in ["", "nothing.ts", "src/a.ts:12:5:7", "src/a.ts:x", "src/a.ts:", "src/a.ts\n", "src/a.ts\0", "https://ami.mn", "file:///etc/hosts"] {
            assert_eq!(resolve(cwd, text), None, "{text:?}");
        }
        assert_eq!(resolve("", "Cargo.toml"), None); // never from the app's own folder
        let opens = |name: &str| is_document(&resolve(cwd, name).unwrap());
        assert!(opens("src/a.ts") && opens("зураг.PNG"));
        for name in ["run.command", "run.sh", "x.webloc", "LICENSE", "src"] {
            assert!(!opens(name), "{name}");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            symlink(dir.join("run.command"), dir.join("readme.txt")).unwrap();
            std::fs::write(dir.join("run.txt"), "").unwrap();
            std::fs::set_permissions(dir.join("run.txt"), std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::create_dir(dir.join("Fake.app")).unwrap();
            assert!(!opens("readme.txt") && !opens("run.txt") && !opens("Fake.app"));
        }
        assert_eq!(target(&dir), Some(Target { dir: slashes(cwd), file: None }));
        assert_eq!(target(&dir.join("run.command")), Some(Target { dir: slashes(cwd), file: Some(slashes(dir.join("run.command").to_str().unwrap())) }));
        assert_eq!(target(&dir.join("gone")), None);
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn strange_windows_names() {
        for text in [r"\\host\share\a.txt", "//host/share", r"\/host\a", r"\\?\C:\a", "a.txt:hidden", r"C:\a.txt::$DATA"] {
            assert!(is_strange_on_windows(text), "{text}");
        }
        assert!(!is_strange_on_windows(r"C:\a\b.txt") && !is_strange_on_windows("src/a.ts") && !is_strange_on_windows("/a"));
    }
}
