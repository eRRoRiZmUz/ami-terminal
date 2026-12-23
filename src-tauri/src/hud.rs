//! Data for the HUD panel: system load, git status and listening dev servers.

use serde::Serialize;
use crate::platform::{command, slashes};
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use sysinfo::{Networks, Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::State;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    cpu: f32,
    mem_used: u64,
    mem_total: u64,
    /// Bytes per second.
    rx: u64,
    tx: u64,
}

struct Sampler {
    system: System,
    networks: Networks,
    at: Instant,
    last: Option<Stats>,
}

/// None when the system can't be sampled: the HUD then shows no load, the terminal still works.
pub struct HudState(Mutex<Option<Sampler>>);

impl Sampler {
    fn new() -> Result<Self, sysinfo::Error> {
        let mut system = System::new()?;
        system.refresh_cpu_usage(); // CPU load is the difference between two samples
        Ok(Sampler { system, networks: Networks::new_with_refreshed_list()?, at: Instant::now(), last: None })
    }
}

impl Default for HudState {
    fn default() -> Self {
        HudState(Mutex::new(Sampler::new().ok()))
    }
}

#[tauri::command(async)]
pub fn hud_stats(state: State<'_, HudState>) -> Option<Stats> {
    state.0.lock().unwrap().as_mut().map(sample)
}

fn sample(s: &mut Sampler) -> Stats {
    let elapsed = s.at.elapsed();
    // Several windows share one sampler: too short an interval gives nonsense numbers.
    if elapsed < Duration::from_millis(500) {
        if let Some(last) = &s.last {
            return last.clone();
        }
    }
    s.system.refresh_cpu_usage();
    s.system.refresh_memory();
    s.networks.refresh(true);
    s.at = Instant::now();
    // Physical interfaces only: a VPN's tunnel would count the same bytes twice.
    let (rx, tx) = s
        .networks
        .iter()
        .filter(|(name, _)| cfg!(windows) || name.to_string_lossy().starts_with("en"))
        .fold((0, 0), |(rx, tx), (_, n)| (rx + n.received(), tx + n.transmitted()));
    let per_sec = |bytes: u64| (bytes as f64 / elapsed.as_secs_f64().max(0.001)) as u64;
    let stats = Stats {
        cpu: s.system.global_cpu_usage(),
        mem_used: s.system.used_memory(),
        mem_total: s.system.total_memory(),
        rx: per_sec(rx),
        tx: per_sec(tx),
    };
    s.last = Some(stats.clone());
    stats
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct GitStatus {
    branch: String,
    changed: u32,
    ahead: u32,
    behind: u32,
}

fn parse_git_status(out: &str) -> GitStatus {
    let mut st = GitStatus::default();
    for line in out.lines() {
        if let Some(b) = line.strip_prefix("# branch.head ") {
            st.branch = b.to_string();
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            let mut n = ab.split(' ').map(|x| x[1..].parse().unwrap_or(0));
            st.ahead = n.next().unwrap_or(0);
            st.behind = n.next().unwrap_or(0);
        } else if !line.starts_with('#') && !line.is_empty() {
            st.changed += 1;
        }
    }
    st
}

#[tauri::command(async)]
pub fn hud_git(cwd: String) -> Option<GitStatus> {
    // This runs by itself in whatever folder is open: take no locks, and don't start a
    // program named by the repository's own config (core.fsmonitor).
    let out = command("git")
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"])
        .current_dir(&cwd)
        .output()
        .ok()?;
    out.status.success().then(|| parse_git_status(&String::from_utf8_lossy(&out.stdout)))
}

#[derive(Serialize)]
pub struct Server {
    port: u16,
    name: String,
    dir: String,
}

fn port_of(addr: &str) -> Option<u16> {
    addr.rsplit(':').next()?.parse().ok()
}

/// `lsof -Fpn` output as port and pid.
#[cfg_attr(windows, allow(dead_code))]
fn parse_lsof(out: &str) -> BTreeMap<u16, u32> {
    let mut pid = 0;
    let mut ports = BTreeMap::new();
    for line in out.lines() {
        if let Some(p) = line.strip_prefix('p') {
            pid = p.parse().unwrap_or(0);
        } else if let Some(port) = line.strip_prefix('n').and_then(port_of) {
            ports.insert(port, pid);
        }
    }
    ports
}

/// `netstat -ano` output as port and pid. The state column is translated on some
/// systems, so a listener is recognized by its remote port 0.
#[cfg_attr(unix, allow(dead_code))]
fn parse_netstat(out: &str) -> BTreeMap<u16, u32> {
    out.lines()
        .filter_map(|l| {
            let w: Vec<&str> = l.split_whitespace().collect();
            let (local, remote, pid) = (w.get(1)?, w.get(2)?, w.last()?);
            (w[0] == "TCP" && remote.ends_with(":0")).then(|| Some((port_of(local)?, pid.parse().ok()?)))?
        })
        .collect()
}

fn listening_ports() -> BTreeMap<u16, u32> {
    #[cfg(windows)]
    let (out, parse) = (command("netstat").args(["-ano"]).output(), parse_netstat);
    #[cfg(not(windows))]
    let (out, parse) = (command("/usr/sbin/lsof").args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]).output(), parse_lsof);
    out.map(|o| parse(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

/// Hide system services and desktop apps, which also listen on ports.
fn is_dev_server(exe: &str) -> bool {
    exe.contains("/Developer/") // Xcode's python3 and friends
        || !(["/System/", "/usr/libexec/", "/usr/sbin/", "/Applications/", "C:/Windows/"].iter().any(|p| exe.starts_with(p))
            || exe.contains("/Library/Application Support/"))
}

#[tauri::command(async)]
pub fn hud_servers() -> Vec<Server> {
    let ports = listening_ports();
    let Ok(mut sys) = System::new() else { return vec![] };
    let pids: Vec<Pid> = ports.values().map(|p| Pid::from_u32(*p)).collect();
    let what = ProcessRefreshKind::nothing().with_exe(UpdateKind::Always).with_cwd(UpdateKind::Always);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, what);
    ports
        .into_iter()
        .filter_map(|(port, pid)| {
            let p = sys.process(Pid::from_u32(pid))?;
            let path = |p: &std::path::Path| slashes(p.to_string_lossy());
            let exe = path(p.exe()?);
            is_dev_server(&exe).then(|| Server {
                port,
                name: exe.rsplit('/').next().unwrap_or(&exe).trim_end_matches(".exe").to_string(),
                dir: p.cwd().map(path).unwrap_or_default(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_status() {
        let out = "# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b src/x.ts\n? new.txt\n";
        assert_eq!(parse_git_status(out), GitStatus { branch: "main".into(), changed: 2, ahead: 2, behind: 1 });
        assert_eq!(parse_git_status("# branch.head (detached)\n").changed, 0);
    }

    #[test]
    fn samples_this_machine() {
        let mut s = Sampler::new().unwrap();
        std::thread::sleep(Duration::from_millis(600));
        let st = sample(&mut s);
        println!("cpu {:.1}% mem {}/{}", st.cpu, st.mem_used, st.mem_total);
        assert!((0.0..=100.0).contains(&st.cpu));
        assert!(st.mem_used > 0 && st.mem_used < st.mem_total);
    }

    #[test]
    fn lsof() {
        let out = "p12\nf5\nn*:3000\nf6\nn[::1]:3001\np99\nf1\nn127.0.0.1:8080\n";
        assert_eq!(parse_lsof(out), BTreeMap::from([(3000, 12), (3001, 12), (8080, 99)]));
    }

    #[test]
    fn netstat() {
        let out = "\r\nActive Connections\r\n\r\n  Proto  Local Address  Foreign Address  State  PID\r\n  TCP    0.0.0.0:3000   0.0.0.0:0   LISTENING   4120\r\n  TCP    [::1]:5173   [::]:0   ABH\u{d6}REN   88\r\n  TCP    10.0.0.2:50000   1.2.3.4:443   ESTABLISHED   7\r\n  UDP    0.0.0.0:53   *:*   9\r\n";
        assert_eq!(parse_netstat(out), BTreeMap::from([(3000, 4120), (5173, 88)]));
    }

    #[test]
    fn only_dev_servers() {
        assert!(is_dev_server("/opt/homebrew/bin/node"));
        assert!(is_dev_server("/Applications/Xcode.app/Contents/Developer/usr/bin/python3"));
        assert!(!is_dev_server("/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter"));
        assert!(is_dev_server("C:/Program Files/nodejs/node.exe"));
        assert!(!is_dev_server("C:/Windows/System32/svchost.exe"));
        assert!(!is_dev_server("/Applications/Figma.app/Contents/MacOS/Figma"));
    }

    #[test]
    fn finds_a_real_server() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(hud_servers().iter().any(|s| s.port == port && !s.dir.is_empty()));
    }
}
