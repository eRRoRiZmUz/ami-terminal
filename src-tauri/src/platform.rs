//! The few things that differ between macOS and Windows.

use std::process::Command;

/// A helper process. On Windows it must not flash a console window.
pub fn command(name: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(name);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// The UI only handles forward slashes; Windows accepts them everywhere we pass them.
pub fn slashes(path: impl Into<String>) -> String {
    let path = path.into();
    if cfg!(windows) { path.replace('\\', "/") } else { path }
}

pub fn home() -> String {
    slashes(std::env::home_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Open a file, folder or web link in its default app.
pub fn open(target: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut c = {
        // Not `cmd /c start`: cmd would interpret & and other characters in the target.
        let is_url = target.contains("://") || target.starts_with("mailto:");
        let mut c = command("rundll32");
        c.arg("url.dll,FileProtocolHandler").arg(if is_url { target.to_string() } else { target.replace('/', "\\") });
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = command("open");
        c.arg("--").arg(target);
        c
    };
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Select a file or folder in Finder or File Explorer.
pub fn reveal(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut c = {
        use std::os::windows::process::CommandExt;
        let mut c = command("explorer");
        c.raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")));
        c
    };
    #[cfg(not(windows))]
    let mut c = {
        let mut c = command("open");
        c.arg("-R").arg("--").arg(path);
        c
    };
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}
