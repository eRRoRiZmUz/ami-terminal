//! Shell processes. Output goes to the UI in blocks, and waits when the UI falls behind,
//! so a program that prints without end cannot freeze the window.

use crate::shell;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use tauri::State;

/// One message to the UI.
const BLOCK: usize = 64 * 1024;
/// Sent to the UI but not drawn yet. xterm.js advises at most 500K, so Ctrl+C stays quick.
const MAX_IN_FLIGHT: usize = 256 * 1024;
/// Read from the program but not sent yet.
const MAX_WAITING: usize = 256 * 1024;

#[derive(Default)]
struct Buffer {
    bytes: Vec<u8>,
    in_flight: usize,
    /// The user closed it: nobody reads the output any more.
    closed: bool,
    ended: bool,
    exit: Option<u32>,
}

#[derive(Default)]
struct Output {
    buffer: Mutex<Buffer>,
    changed: Condvar,
}

impl Output {
    fn update(&self, change: impl FnOnce(&mut Buffer)) {
        change(&mut self.buffer.lock().unwrap());
        self.changed.notify_all();
    }

    fn push(&self, bytes: &[u8]) {
        let b = self.buffer.lock().unwrap();
        let mut b = self.changed.wait_while(b, |b| b.bytes.len() >= MAX_WAITING && !b.closed).unwrap();
        if !b.closed {
            b.bytes.extend_from_slice(bytes);
        }
        drop(b);
        self.changed.notify_all();
    }

    /// The next block, or None when everything was sent or nobody listens.
    fn next(&self) -> Option<Vec<u8>> {
        let b = self.buffer.lock().unwrap();
        let mut b = self
            .changed
            .wait_while(b, |b| {
                let can_send = !b.bytes.is_empty() && b.in_flight < MAX_IN_FLIGHT;
                let done = b.bytes.is_empty() && b.ended && b.exit.is_some();
                !(can_send || done || b.closed)
            })
            .unwrap();
        if b.closed || b.bytes.is_empty() {
            return None;
        }
        let n = b.bytes.len().min(BLOCK);
        let block = b.bytes.drain(..n).collect();
        b.in_flight += n;
        drop(b);
        self.changed.notify_all();
        Some(block)
    }
}

struct Pty {
    pid: u32,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    input: mpsc::Sender<Vec<u8>>,
    output: Arc<Output>,
}

impl Pty {
    /// Ask the shell and the program in front to end, like closing any terminal does.
    fn hang_up(&mut self) {
        self.output.update(|b| b.closed = true);
        #[cfg(unix)]
        if let Some(front) = self.master.process_group_leader() {
            unsafe { libc::killpg(front, libc::SIGHUP) };
        }
        let _ = self.killer.kill();
    }

    /// The process group in front, when it isn't the shell itself.
    #[cfg(unix)]
    fn front(&self) -> Option<u32> {
        self.master.process_group_leader().map(|p| p as u32).filter(|p| *p != self.pid)
    }
}

type Table = Arc<Mutex<HashMap<u32, Pty>>>;

#[derive(Default)]
pub struct Ptys {
    table: Table,
    count: AtomicU32,
}

impl Ptys {
    pub fn close_all(&self) {
        self.table.lock().unwrap().values_mut().for_each(Pty::hang_up);
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Start a shell. `on_output` gets raw bytes, and at the very end the exit code as a number.
#[tauri::command(async)]
pub fn pty_open(state: State<'_, Ptys>, scripts: State<'_, shell::ShellDir>, cwd: String, cols: u16, rows: u16, on_output: Channel<Response>) -> Result<u32, String> {
    let id = state.count.fetch_add(1, Ordering::SeqCst) + 1;
    open(&state.table, id, shell::build(&cwd, &scripts.0), size(cols, rows), move |body| on_output.send(Response::new(body)).is_ok())?;
    Ok(id)
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn open(table: &Table, id: u32, shell: CommandBuilder, size: PtySize, send: impl Fn(InvokeResponseBody) -> bool + Send + 'static) -> Result<(), String> {
    let pair = native_pty_system().openpty(size).map_err(text)?;
    let mut child = pair.slave.spawn_command(shell).map_err(text)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(text)?;
    let mut writer = pair.master.take_writer().map_err(text)?;
    let output = Arc::new(Output::default());
    let (input, typed) = mpsc::channel::<Vec<u8>>();
    let pid = child.process_id().unwrap_or(0);
    let pty = Pty { pid, master: pair.master, killer: child.clone_killer(), input, output: output.clone() };
    table.lock().unwrap().insert(id, pty);

    // A program that doesn't read its input blocks the writer, so that has a thread too.
    thread::spawn(move || {
        while let Ok(bytes) = typed.recv() {
            if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                break;
            }
        }
    });
    let out = output.clone();
    thread::spawn(move || {
        let mut block = vec![0; BLOCK];
        while let Ok(n @ 1..) = reader.read(&mut block) {
            out.push(&block[..n]);
        }
        out.update(|b| b.ended = true);
    });
    let out = output.clone();
    thread::spawn(move || {
        while let Some(block) = out.next() {
            if !send(InvokeResponseBody::Raw(block)) {
                return out.update(|b| b.closed = true);
            }
        }
        let b = out.buffer.lock().unwrap();
        if let (false, Some(code)) = (b.closed, b.exit) {
            send(InvokeResponseBody::Json(code.to_string()));
        }
    });
    let table = table.clone();
    thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
        // On Windows the output only ends after the console itself is dropped.
        let pty = table.lock().unwrap().remove(&id);
        drop(pty);
        output.update(|b| b.exit = Some(code));
    });
    Ok(())
}

/// The body is the raw input, the `id` header names the shell.
#[tauri::command]
pub fn pty_write(state: State<'_, Ptys>, request: Request<'_>) -> Result<(), String> {
    let id = request.headers().get("id").and_then(|h| h.to_str().ok()?.parse().ok()).ok_or("no id")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("not raw".into()) };
    if let Some(p) = state.table.lock().unwrap().get(&id) {
        let _ = p.input.send(bytes.clone());
    }
    Ok(())
}

/// The UI has drawn `bytes` more of the output.
#[tauri::command]
pub fn pty_ack(state: State<'_, Ptys>, id: u32, bytes: usize) {
    if let Some(p) = state.table.lock().unwrap().get(&id) {
        p.output.update(|b| b.in_flight = b.in_flight.saturating_sub(bytes));
    }
}

#[tauri::command]
pub fn pty_resize(state: State<'_, Ptys>, id: u32, cols: u16, rows: u16) {
    if let Some(p) = state.table.lock().unwrap().get(&id) {
        let _ = p.master.resize(size(cols, rows));
    }
}

#[tauri::command]
pub fn pty_close(state: State<'_, Ptys>, id: u32) {
    close(&state.table, id);
}

fn close(table: &Table, id: u32) {
    let Some(pid) = table.lock().unwrap().get_mut(&id).map(|p| (p.hang_up(), p.pid).1) else { return };
    #[cfg(unix)]
    {
        let table = table.clone();
        thread::spawn(move || {
            thread::sleep(std::time::Duration::from_secs(2));
            // Still in the table: the shell ignored the request.
            if pid > 0 && table.lock().unwrap().contains_key(&id) {
                unsafe { libc::kill(pid as i32, libc::SIGKILL) };
            }
        });
    }
    #[cfg(windows)]
    let _ = pid;
}

#[derive(Serialize)]
pub struct Info {
    id: u32,
    pid: u32,
    cwd: Option<String>,
    /// Name of the program in front, when it isn't the shell.
    running: Option<String>,
}

#[tauri::command(async)]
pub fn pty_info(state: State<'_, Ptys>) -> Vec<Info> {
    info(&state.table)
}

#[cfg(unix)]
fn info(table: &Table) -> Vec<Info> {
    let list: Vec<(u32, u32, Option<u32>)> = table.lock().unwrap().iter().map(|(id, p)| (*id, p.pid, p.front())).collect();
    let pids: Vec<Pid> = list.iter().flat_map(|(_, pid, front)| [Some(*pid), *front]).flatten().map(Pid::from_u32).collect();
    let sys = processes(ProcessesToUpdate::Some(&pids));
    let find = |pid: u32| sys.as_ref()?.process(Pid::from_u32(pid));
    list.into_iter()
        .map(|(id, pid, front)| Info {
            id,
            pid,
            cwd: find(pid).and_then(shell::cwd_of),
            // The first program of a pipe can be gone already: then the name is unknown.
            running: front.map(|f| find(f).map(|p| p.name().to_string_lossy().into_owned()).unwrap_or_default()),
        })
        .collect()
}

/// Windows has no program "in front", so any child of the shell counts.
#[cfg(windows)]
fn info(table: &Table) -> Vec<Info> {
    let list: Vec<(u32, u32)> = table.lock().unwrap().iter().map(|(id, p)| (*id, p.pid)).collect();
    let sys = processes(ProcessesToUpdate::All);
    let child_of = |pid: u32| {
        let all = sys.as_ref()?.processes().values();
        all.filter(|p| p.parent() == Some(Pid::from_u32(pid)))
            .map(|p| p.name().to_string_lossy().trim_end_matches(".exe").to_string())
            .find(|name| name != "conhost" && name != "OpenConsole")
    };
    list.into_iter()
        .map(|(id, pid)| Info {
            id,
            pid,
            cwd: sys.as_ref().and_then(|s| s.process(Pid::from_u32(pid))).and_then(shell::cwd_of),
            running: child_of(pid),
        })
        .collect()
}

fn processes(which: ProcessesToUpdate) -> Option<System> {
    let mut sys = System::new().ok()?;
    sys.refresh_processes_specifics(which, true, ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always));
    Some(sys)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn until(what: &str, ok: impl Fn() -> bool) {
        let began = Instant::now();
        while !ok() {
            assert!(began.elapsed() < Duration::from_secs(10), "waited too long: {what}");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn output_waits_for_the_ui() {
        let out = Arc::new(Output::default());
        let o = out.clone();
        let feeder = thread::spawn(move || {
            (0..40).for_each(|_| o.push(&[b'x'; BLOCK]));
            o.update(|b| (b.ended, b.exit) = (true, Some(0)));
        });
        let sent: usize = (0..MAX_IN_FLIGHT / BLOCK).map(|_| out.next().unwrap().len()).sum();
        assert_eq!(sent, MAX_IN_FLIGHT);
        thread::sleep(Duration::from_millis(100));
        assert!(!feeder.is_finished(), "the program must be held back");
        out.update(|b| b.in_flight = 0);
        let mut total = sent;
        while let Some(block) = out.next() {
            total += block.len();
            out.update(|b| b.in_flight = 0);
        }
        assert_eq!(total, 40 * BLOCK);
        feeder.join().unwrap();
    }

    #[test]
    fn closing_frees_a_blocked_reader() {
        let out = Arc::new(Output::default());
        let o = out.clone();
        let feeder = thread::spawn(move || (0..40).for_each(|_| o.push(&[b'x'; BLOCK])));
        out.update(|b| b.closed = true);
        feeder.join().unwrap();
        assert!(out.next().is_none());
    }

    #[test]
    fn a_real_shell_runs_and_closes() {
        let table = Table::default();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        let got = move |body| {
            if let InvokeResponseBody::Raw(b) = body {
                s.lock().unwrap().extend(b);
            }
            true
        };
        open(&table, 1, shell::build("/usr/bin", std::path::Path::new("shell")), size(80, 24), got).unwrap();
        let type_in = |t: &str| table.lock().unwrap()[&1].input.send(t.as_bytes().to_vec()).unwrap();
        type_in("printf '\\304\\240%s' done; sleep 50\n");
        until("output", || String::from_utf8_lossy(&seen.lock().unwrap()).contains("\u{120}done"));
        until("sleep in front", || info(&table)[0].running.as_deref() == Some("sleep"));
        let i = &info(&table)[0];
        assert_eq!(i.cwd.as_deref(), Some("/usr/bin"));
        let pid = i.pid as i32;
        close(&table, 1);
        until("shell gone", || table.lock().unwrap().is_empty() && unsafe { libc::kill(pid, 0) } != 0);
    }
}
