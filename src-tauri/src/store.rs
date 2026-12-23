//! state.json: the window, and whatever the UI wants to remember.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

/// Logical pixels, so it fits a screen with another scale too.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Saved {
    pub window: Option<Bounds>,
    #[serde(default)]
    pub ui: Value,
}

pub struct Store {
    path: PathBuf,
    saved: Mutex<Saved>,
}

/// A broken file is set aside instead of being overwritten.
fn read(path: &Path) -> Saved {
    let Ok(text) = std::fs::read(path) else { return Saved::default() };
    serde_json::from_slice(&text).unwrap_or_else(|_| {
        let _ = std::fs::rename(path, path.with_extension("broken.json"));
        Saved::default()
    })
}

/// Through a second file, so a crash in the middle never leaves half a state.
fn write(path: &Path, saved: &Saved) -> Result<(), String> {
    let text = serde_json::to_vec_pretty(saved).map_err(|e| e.to_string())?;
    let new = path.with_extension("new.json");
    std::fs::create_dir_all(path.parent().unwrap_or(path)).map_err(|e| e.to_string())?;
    std::fs::write(&new, text).and_then(|_| std::fs::rename(&new, path)).map_err(|e| e.to_string())
}

impl Store {
    pub fn load(app: &AppHandle) -> tauri::Result<Store> {
        let path = app.path().app_data_dir()?.join("state.json");
        Ok(Store { saved: Mutex::new(read(&path)), path })
    }

    pub fn bounds(&self) -> Option<Bounds> {
        self.saved.lock().unwrap().window
    }

    pub fn ui(&self) -> Value {
        self.saved.lock().unwrap().ui.clone()
    }
}

fn bounds_of(w: &WebviewWindow, before: Option<Bounds>) -> tauri::Result<Option<Bounds>> {
    // A big window keeps the size it returns to.
    if w.is_minimized()? || w.is_fullscreen()? || w.is_maximized()? {
        return Ok(before.map(|b| Bounds { maximized: w.is_maximized().unwrap_or(false), ..b }));
    }
    let scale = w.scale_factor()?;
    let (at, size) = (w.outer_position()?.to_logical(scale), w.inner_size()?.to_logical(scale));
    Ok(Some(Bounds { x: at.x, y: at.y, width: size.width, height: size.height, maximized: false }))
}

#[tauri::command]
pub fn state_save(store: tauri::State<'_, Store>, window: WebviewWindow, ui: Value) -> Result<(), String> {
    let mut saved = store.saved.lock().unwrap();
    saved.window = bounds_of(&window, saved.window).unwrap_or(saved.window);
    saved.ui = ui;
    write(&store.path, &saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_survives_a_broken_file() {
        let dir = std::env::temp_dir().join(format!("ami-store-{}", std::process::id()));
        let path = dir.join("state.json");
        assert!(read(&path).window.is_none());
        let window = Some(Bounds { x: 1.0, y: 2.0, width: 900.0, height: 600.0, maximized: true });
        write(&path, &Saved { window, ui: serde_json::json!({ "lang": "mn" }) }).unwrap();
        let back = read(&path);
        assert_eq!((back.window, back.ui["lang"].as_str()), (window, Some("mn")));
        std::fs::write(&path, "{ half").unwrap();
        assert!(read(&path).ui.is_null());
        assert_eq!(std::fs::read_to_string(dir.join("state.broken.json")).unwrap(), "{ half");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
