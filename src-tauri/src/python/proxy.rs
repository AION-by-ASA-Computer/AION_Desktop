//! The proxy of the Windows system, for uv: what a corporate PC configures automatically.
//!
//! Role: uv downloads CPython and the Python packages (`python/shared.rs`, `python/packages.rs`,
//! the PDF extractor in `extract.rs`). It honours `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`, and
//! since "Respect system proxies on macOS and Windows" (uv #15221, August 2025; we ship 0.13.x) also
//! a proxy written in the Windows settings ("Usa un server proxy"). What it does not do is the
//! **automatic** configuration most companies use: a PAC script ("Usa script di installazione") or
//! WPAD auto-detection ("Rileva automaticamente le impostazioni"). Without it, on such a network the
//! Python environment cannot be installed and the agent's scripts never run.
//!
//! So, once per process, [`env`] asks Windows (WinHTTP, the same resolver the system uses) which
//! proxy serves PyPI and returns it as the variables uv reads; `apply_uv_state` sets them on every
//! uv command. Nothing is done when:
//! - the user already set one of the proxy variables (their choice wins, uv reads it as it is);
//! - Windows has no automatic configuration (no proxy, or a fixed one uv reads by itself);
//! - the script says DIRECT, or cannot be resolved (uv then tries as it would have anyway).
//!
//! Limits: one proxy is chosen for every host uv contacts (resolved for `pypi.org`; PyPI's files,
//! the Python downloads on GitHub normally go through the same one); proxies that require NTLM or
//! Kerberos login are not supported by uv. Never contains credentials: a PAC answer is `host:port`.
//! See `docs/piano-sandbox-agente.md`, Fase 3 ("Proxy aziendali").

use std::sync::OnceLock;

/// URL the proxy is resolved for: the package index, the first and most frequent host uv contacts.
#[cfg_attr(not(windows), allow(dead_code))]
const PROBE_URL: &str = "https://pypi.org/simple/";

/// Variables that, already set by the user, mean "leave the proxy alone" (uv reads them itself).
const USER_PROXY_VARS: &[&str] = &["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"];

/// The proxy variables to give uv, resolved on first use and kept for the life of the app (a PAC
/// lookup can take seconds; a network change during a session is rare and only costs a restart).
pub fn env() -> &'static [(String, String)] {
  static RESOLVED: OnceLock<Vec<(String, String)>> = OnceLock::new();
  RESOLVED.get_or_init(|| {
    let user_set =
      std::env::vars().any(|(k, _)| USER_PROXY_VARS.contains(&k.to_ascii_uppercase().as_str()));
    if user_set {
      return Vec::new();
    }
    let vars = system::resolve(PROBE_URL).map(|found| variables(&found)).unwrap_or_default();
    if !vars.is_empty() {
      log::info!("python: using the system's automatic proxy configuration for uv");
    }
    vars
  })
}

/// What Windows answered for [`PROBE_URL`]: the raw proxy list and bypass list.
#[derive(Debug, Default, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
struct Found {
  proxy: String,
  bypass: String,
}

/// The variables for uv from a WinHTTP answer; empty when it names no usable proxy.
fn variables(found: &Found) -> Vec<(String, String)> {
  let Some(proxy) = pick_proxy(&found.proxy) else { return Vec::new() };
  let mut vars =
    vec![("HTTPS_PROXY".to_string(), proxy.clone()), ("HTTP_PROXY".to_string(), proxy)];
  if let Some(no_proxy) = no_proxy(&found.bypass) {
    vars.push(("NO_PROXY".to_string(), no_proxy));
  }
  vars
}

/// The proxy URL to use from a WinHTTP proxy list.
///
/// The list separates entries with `;` or spaces; an entry is `host:port`, `scheme=host:port`
/// (per-protocol, as written in the Windows settings) or `DIRECT`. The first `https=` entry wins,
/// then the first entry without a scheme; `http://` is added because uv wants a URL and corporate
/// proxies take HTTPS through `CONNECT` on a plain HTTP port.
fn pick_proxy(list: &str) -> Option<String> {
  let entries: Vec<&str> =
    list.split([';', ' ']).map(str::trim).filter(|e| !e.is_empty()).collect();
  let chosen = entries
    .iter()
    .find_map(|e| e.strip_prefix("https="))
    .or_else(|| entries.iter().copied().find(|e| !e.contains('=')))?;
  if chosen.eq_ignore_ascii_case("DIRECT") {
    return None;
  }
  Some(if chosen.contains("://") { chosen.to_string() } else { format!("http://{chosen}") })
}

/// `NO_PROXY` from a Windows bypass list (`*.corp.local;10.*;<local>`), or `None` when empty.
///
/// uv (through reqwest) matches a domain and its sub-domains by name, so `*.corp.local` becomes
/// `.corp.local`. `<local>` (names without a dot) and IP wildcards like `10.*` have no equivalent
/// there and are dropped: those hosts are never package indexes.
fn no_proxy(list: &str) -> Option<String> {
  let hosts: Vec<String> = list
    .split([';', ' ', ','])
    .map(str::trim)
    .filter(|e| !e.is_empty() && !e.eq_ignore_ascii_case("<local>") && !e.ends_with('*'))
    .map(|e| e.strip_prefix('*').unwrap_or(e).to_string())
    .collect();
  (!hosts.is_empty()).then(|| hosts.join(","))
}

/// The WinHTTP side: only Windows has it.
#[cfg(windows)]
mod system {
  use super::Found;
  use windows_sys::Win32::Foundation::GlobalFree;
  use windows_sys::Win32::Networking::WinHttp::{
    WINHTTP_ACCESS_TYPE_NAMED_PROXY, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_AUTO_DETECT_TYPE_DHCP,
    WINHTTP_AUTO_DETECT_TYPE_DNS_A, WINHTTP_AUTOPROXY_AUTO_DETECT, WINHTTP_AUTOPROXY_CONFIG_URL,
    WINHTTP_AUTOPROXY_OPTIONS, WINHTTP_CURRENT_USER_IE_PROXY_CONFIG, WINHTTP_PROXY_INFO,
    WinHttpCloseHandle, WinHttpGetIEProxyConfigForCurrentUser, WinHttpGetProxyForUrl, WinHttpOpen,
    WinHttpSetTimeouts,
  };
  use windows_sys::core::PWSTR;

  /// Longest wait for each step of the lookup (WPAD discovery, PAC download): a slow or absent
  /// script must not hold the first Python installation for minutes.
  const TIMEOUT_MS: i32 = 5_000;

  /// NUL-terminated UTF-16, for the API.
  fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
  }

  /// Reads a string WinHTTP allocated, then frees it (the API documents `GlobalFree`).
  ///
  /// # Safety
  /// `p` is null or a NUL-terminated string allocated by WinHTTP and not freed yet.
  unsafe fn take(p: PWSTR) -> Option<String> {
    if p.is_null() {
      return None;
    }
    // SAFETY: guaranteed by the caller; the length stops at the terminating NUL.
    let text = unsafe {
      let len = (0..).take_while(|&i| *p.add(i) != 0).count();
      String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
    };
    // SAFETY: allocated by WinHTTP with GlobalAlloc, freed once here.
    unsafe { GlobalFree(p.cast()) };
    Some(text)
  }

  /// The proxy Windows would use for `url` with the user's automatic configuration (PAC script or
  /// WPAD), or `None` when there is no automatic configuration or it answers "no proxy".
  pub(super) fn resolve(url: &str) -> Option<Found> {
    // What the user configured in "Impostazioni > Rete > Proxy" (the same values Edge uses).
    let mut ie = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
    // SAFETY: `ie` is a valid out-pointer; the strings it receives are taken (and freed) below.
    if unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut ie) } == 0 {
      return None;
    }
    // SAFETY: each pointer comes from the call above and is taken once.
    let (auto_url, _fixed, _bypass) =
      unsafe { (take(ie.lpszAutoConfigUrl), take(ie.lpszProxy), take(ie.lpszProxyBypass)) };
    // A fixed proxy, or none: uv reads it from the system by itself.
    if ie.fAutoDetect == 0 && auto_url.is_none() {
      return None;
    }
    lookup(url, auto_url.as_deref())
  }

  /// Runs the PAC script at `script` (or, with `None`, the one WPAD discovers) for `url`.
  pub(super) fn lookup(url: &str, script: Option<&str>) -> Option<Found> {
    let agent = wide("AION Desktop");
    // SAFETY: valid NUL-terminated agent; null proxy names as the API allows for NO_PROXY.
    let session = unsafe {
      WinHttpOpen(
        agent.as_ptr(),
        WINHTTP_ACCESS_TYPE_NO_PROXY,
        std::ptr::null(),
        std::ptr::null(),
        0,
      )
    };
    if session.is_null() {
      return None;
    }
    // SAFETY: `session` is a live handle.
    unsafe { WinHttpSetTimeouts(session, TIMEOUT_MS, TIMEOUT_MS, TIMEOUT_MS, TIMEOUT_MS) };

    let script = script.map(wide);
    let mut options = WINHTTP_AUTOPROXY_OPTIONS {
      dwFlags: if script.is_some() {
        WINHTTP_AUTOPROXY_CONFIG_URL
      } else {
        WINHTTP_AUTOPROXY_AUTO_DETECT
      },
      dwAutoDetectFlags: if script.is_some() {
        0
      } else {
        WINHTTP_AUTO_DETECT_TYPE_DHCP | WINHTTP_AUTO_DETECT_TYPE_DNS_A
      },
      lpszAutoConfigUrl: script.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
      lpvReserved: std::ptr::null_mut(),
      dwReserved: 0,
      // The PAC server may ask for the Windows login: answer it, as the system resolver does.
      fAutoLogonIfChallenged: 1,
    };
    let target = wide(url);
    let mut info = WINHTTP_PROXY_INFO::default();
    // SAFETY: live session, NUL-terminated URL, valid options and out-pointer; `script` outlives
    // the call.
    let ok =
      unsafe { WinHttpGetProxyForUrl(session, target.as_ptr(), &mut options, &mut info) } != 0;
    // SAFETY: the strings in `info` are allocated by the call (or null) and taken once.
    let (proxy, bypass) = unsafe { (take(info.lpszProxy), take(info.lpszProxyBypass)) };
    // SAFETY: closes the handle opened above, once.
    unsafe { WinHttpCloseHandle(session) };

    if !ok {
      log::warn!(
        "python: the system's automatic proxy configuration could not be resolved: {}",
        std::io::Error::last_os_error()
      );
      return None;
    }
    if info.dwAccessType != WINHTTP_ACCESS_TYPE_NAMED_PROXY {
      return None;
    }
    Some(Found { proxy: proxy?, bypass: bypass.unwrap_or_default() })
  }
}

/// Elsewhere uv reads the system proxy (macOS) or the variables by itself.
#[cfg(not(windows))]
mod system {
  pub(super) fn resolve(_url: &str) -> Option<super::Found> {
    None
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Scenario: the forms a PAC answer or a Windows setting can take become one proxy URL for uv;
  /// DIRECT and empty answers mean no proxy.
  #[test]
  fn the_proxy_is_picked_from_a_windows_list() {
    assert_eq!(pick_proxy("proxy.corp:8080").as_deref(), Some("http://proxy.corp:8080"));
    assert_eq!(pick_proxy("p1.corp:8080; p2.corp:3128").as_deref(), Some("http://p1.corp:8080"));
    assert_eq!(pick_proxy("p1:80 p2:80").as_deref(), Some("http://p1:80"));
    assert_eq!(pick_proxy("http=web:80;https=secure:443").as_deref(), Some("http://secure:443"));
    assert_eq!(pick_proxy("http://already.url:8080").as_deref(), Some("http://already.url:8080"));
    assert_eq!(pick_proxy("DIRECT"), None);
    assert_eq!(pick_proxy(""), None);
    assert_eq!(pick_proxy("ftp=only:21"), None);
  }

  /// Scenario: the Windows bypass list becomes NO_PROXY, dropping what uv cannot match.
  #[test]
  fn the_bypass_list_becomes_no_proxy() {
    assert_eq!(
      no_proxy("*.corp.local;intranet.example.com;<local>;10.*").as_deref(),
      Some(".corp.local,intranet.example.com")
    );
    assert_eq!(no_proxy("<local>"), None);
    assert_eq!(no_proxy(""), None);
  }

  /// Scenario: a resolved proxy gives uv the HTTPS and HTTP variables, plus NO_PROXY when there is
  /// a bypass list; a DIRECT answer gives nothing.
  #[test]
  fn a_resolved_proxy_becomes_variables() {
    let found = Found { proxy: "proxy.corp:8080".into(), bypass: "*.corp.local".into() };
    let vars = variables(&found);
    assert_eq!(
      vars,
      [
        ("HTTPS_PROXY".to_string(), "http://proxy.corp:8080".to_string()),
        ("HTTP_PROXY".to_string(), "http://proxy.corp:8080".to_string()),
        ("NO_PROXY".to_string(), ".corp.local".to_string()),
      ]
    );
    assert!(variables(&Found { proxy: "DIRECT".into(), bypass: String::new() }).is_empty());
  }

  /// Scenario (Windows): a PAC script served by a local web server is run by WinHTTP and its proxy
  /// and the DIRECT exception come back as uv variables, without touching the system settings.
  #[cfg(windows)]
  #[test]
  fn a_pac_script_is_resolved_by_windows() {
    use std::io::{Read, Write};
    let pac = "function FindProxyForURL(url, host) { if (host == 'pypi.org') return 'PROXY proxy.test:3128; DIRECT'; return 'DIRECT'; }";
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    // Answers every request with the script (WinHTTP may fetch it more than once).
    std::thread::spawn(move || {
      for stream in listener.incoming().flatten() {
        let mut stream = stream;
        let mut buf = [0u8; 2048];
        let _ = stream.read(&mut buf);
        let head = format!(
          "HTTP/1.1 200 OK\r\nContent-Type: application/x-ns-proxy-autoconfig\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
          pac.len()
        );
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(pac.as_bytes());
      }
    });
    let script = format!("http://127.0.0.1:{port}/proxy.pac");
    let found =
      system::lookup(PROBE_URL, Some(&script)).expect("the PAC names a proxy for pypi.org");
    assert_eq!(
      variables(&found)[0],
      ("HTTPS_PROXY".to_string(), "http://proxy.test:3128".to_string())
    );
    assert_eq!(
      system::lookup("https://example.com/", Some(&script)),
      None,
      "DIRECT means no proxy"
    );
  }

  /// Scenario (Windows, this machine): the real lookup runs without crashing and, on a PC with no
  /// automatic configuration, adds nothing. Prints what it found, for a manual check on a corporate PC.
  #[test]
  fn the_real_lookup_is_safe() {
    let found = system::resolve(PROBE_URL);
    eprintln!("system proxy for {PROBE_URL}: {found:?}");
    if let Some(found) = found {
      assert!(!found.proxy.is_empty());
    }
  }
}
