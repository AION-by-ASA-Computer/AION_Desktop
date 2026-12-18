//! Discovery and launch of the installed Chromium-based browser used by the agent.
//!
//! AION ships no Chromium of its own (`docs/piano-browser-integrato.md`, "Il modello in breve"): the
//! shell looks for an installed browser and starts it with a dedicated profile and the DevTools
//! protocol on a pipe (`--remote-debugging-pipe`), so no TCP port is opened. This module only finds
//! the executable and starts the process with the pipe on fds 3/4; the protocol itself is spoken by
//! [`super::cdp::CdpClient`] over the two [`std::fs::File`]s returned in [`BrowserProcess`].
//!
//! Lifetime: on Windows the browser is placed in a Job Object with "kill on close", so it dies with
//! the shell even if the shell crashes. On Linux the child gets `PR_SET_PDEATHSIG`. macOS has no
//! equivalent: there the shell must close it explicitly (dropping [`BrowserProcess`] does).
//!
//! Used by [`super::Browser::launch`].

use std::ffi::OsString;
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Browser families we can drive over CDP, in order of preference.
///
/// Product requirement: when both Chrome and Edge are installed, Chrome wins, on every system.
/// Brave and Chromium are fallbacks for machines that have neither.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserKind {
  Chrome,
  Edge,
  Brave,
  Chromium,
}

impl BrowserKind {
  /// Preference order used by [`find_browser`].
  pub const PREFERENCE: [BrowserKind; 4] =
    [BrowserKind::Chrome, BrowserKind::Edge, BrowserKind::Brave, BrowserKind::Chromium];

  /// Human-readable name, for logs and for the UI status ("Chrome", "Edge", ...).
  pub fn display_name(self) -> &'static str {
    match self {
      BrowserKind::Chrome => "Google Chrome",
      BrowserKind::Edge => "Microsoft Edge",
      BrowserKind::Brave => "Brave",
      BrowserKind::Chromium => "Chromium",
    }
  }
}

/// An installed browser found on this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserInstall {
  pub kind: BrowserKind,
  pub executable: PathBuf,
}

/// Finds the preferred installed browser (Chrome → Edge → Brave → Chromium), or `None` when no
/// supported browser is installed (the UI then explains the options to the user).
pub fn find_browser() -> Option<BrowserInstall> {
  pick_first_existing(&candidates(), |p| p.is_file())
}

/// Returns the first candidate whose path satisfies `exists`. Candidates must already be sorted by
/// preference: [`candidates`] lists every location of a kind before moving to the next kind, which
/// is what makes "Chrome before Edge" hold regardless of where each one is installed.
/// `exists` is injected so the ordering can be unit-tested without real installs.
fn pick_first_existing(
  candidates: &[(BrowserKind, PathBuf)],
  exists: impl Fn(&Path) -> bool,
) -> Option<BrowserInstall> {
  candidates
    .iter()
    .find(|(_, path)| exists(path))
    .map(|(kind, path)| BrowserInstall { kind: *kind, executable: path.clone() })
}

/// Candidate executable paths for this system, grouped by kind in preference order.
fn candidates() -> Vec<(BrowserKind, PathBuf)> {
  #[cfg(windows)]
  {
    let env = |name: &str| std::env::var_os(name).map(PathBuf::from);
    windows_candidates(env("ProgramFiles"), env("ProgramFiles(x86)"), env("LOCALAPPDATA"))
  }
  #[cfg(target_os = "macos")]
  {
    macos_candidates(std::env::var_os("HOME").map(PathBuf::from))
  }
  #[cfg(all(unix, not(target_os = "macos")))]
  {
    linux_candidates(std::env::var_os("PATH"))
  }
}

/// Windows install locations. Machine-wide installs live under `%ProgramFiles%` (64-bit) or
/// `%ProgramFiles(x86)%` (Edge, and older 32-bit Chrome); per-user installs (Chrome without admin
/// rights, Chromium builds) live under `%LOCALAPPDATA%`. Roots are parameters so tests can check
/// the ordering with fake directories.
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_candidates(
  program_files: Option<PathBuf>,
  program_files_x86: Option<PathBuf>,
  local_app_data: Option<PathBuf>,
) -> Vec<(BrowserKind, PathBuf)> {
  let roots: Vec<PathBuf> =
    [program_files, program_files_x86, local_app_data].into_iter().flatten().collect();
  let relative = |kind: BrowserKind| -> &'static str {
    match kind {
      BrowserKind::Chrome => r"Google\Chrome\Application\chrome.exe",
      BrowserKind::Edge => r"Microsoft\Edge\Application\msedge.exe",
      BrowserKind::Brave => r"BraveSoftware\Brave-Browser\Application\brave.exe",
      BrowserKind::Chromium => r"Chromium\Application\chrome.exe",
    }
  };
  BrowserKind::PREFERENCE
    .iter()
    .flat_map(|&kind| roots.iter().map(move |root| (kind, root.join(relative(kind)))))
    .collect()
}

/// macOS install locations: the system `/Applications` first, then the per-user `~/Applications`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_candidates(home: Option<PathBuf>) -> Vec<(BrowserKind, PathBuf)> {
  let mut roots = vec![PathBuf::from("/Applications")];
  if let Some(home) = home {
    roots.push(home.join("Applications"));
  }
  let relative = |kind: BrowserKind| -> &'static str {
    match kind {
      BrowserKind::Chrome => "Google Chrome.app/Contents/MacOS/Google Chrome",
      BrowserKind::Edge => "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      BrowserKind::Brave => "Brave Browser.app/Contents/MacOS/Brave Browser",
      BrowserKind::Chromium => "Chromium.app/Contents/MacOS/Chromium",
    }
  };
  BrowserKind::PREFERENCE
    .iter()
    .flat_map(|&kind| roots.iter().map(move |root| (kind, root.join(relative(kind)))))
    .collect()
}

/// Linux: browsers are looked up by their launcher names on `PATH` (distribution packages and the
/// vendors' .deb/.rpm all install one of these). Stable channels first.
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
fn linux_candidates(path_var: Option<OsString>) -> Vec<(BrowserKind, PathBuf)> {
  let dirs: Vec<PathBuf> =
    path_var.map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
  let names = |kind: BrowserKind| -> &'static [&'static str] {
    match kind {
      BrowserKind::Chrome => &["google-chrome-stable", "google-chrome"],
      BrowserKind::Edge => &["microsoft-edge-stable", "microsoft-edge"],
      BrowserKind::Brave => &["brave-browser", "brave"],
      BrowserKind::Chromium => &["chromium", "chromium-browser"],
    }
  };
  let mut out = Vec::new();
  for kind in BrowserKind::PREFERENCE {
    for name in names(kind) {
      for dir in &dirs {
        out.push((kind, dir.join(name)));
      }
    }
  }
  out
}

/// Where the browser window goes. The agent screen streams the page into the panel, so by default
/// there is no window at all ([`WindowMode::Headless`]); "Apri nella finestra" relaunches the same
/// profile with a [`WindowMode::Visible`] window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowMode {
  /// Normal window. Size and position are left to the browser, which remembers them in the
  /// profile: a fixed size overflowed small or scaled screens (1280x720 logical at 150%).
  Visible,
  /// Real window placed far outside every screen. Never minimized: minimized windows stop painting,
  /// off-screen ones keep painting (measured in the phase 0 spike: 55 fps of screencast). Only the
  /// fallback when headless cannot start (e.g. the "HeadlessMode" policy of Chrome/Edge): it still
  /// shows in the taskbar and in Alt+Tab.
  Offscreen,
  /// No window (`--headless=new`, the same Chrome as the windowed one since Chrome 112): nothing in
  /// the taskbar. The streaming, input, popups and dialogs work the same (all browser probes pass).
  /// Pages would see "HeadlessChrome" in the user agent: `Browser::launch` corrects it over CDP.
  Headless,
}

/// Screen size headless pages see (`screen.width`/`height`). Without it Chrome reports 800x600,
/// a size no real desktop has and a classic headless tell.
const HEADLESS_SCREEN: &str = "--screen-info={1920x1080}";

/// Everything needed to start the browser.
#[derive(Debug, Clone)]
pub struct LaunchOptions {
  pub executable: PathBuf,
  /// Profile folder. Persistent profile: `<app data>/browser-profile` ([`default_profile_dir`]);
  /// throw-away profiles use a temporary folder deleted by the caller.
  pub user_data_dir: PathBuf,
  pub window: WindowMode,
  /// Window size in device-independent pixels. Used for [`WindowMode::Offscreen`] and
  /// [`WindowMode::Headless`], where it is the size of the page the agent screen streams.
  pub window_size: (u32, u32),
}

/// Persistent profile folder of the agent browser, inside the app data folder. Separate from the
/// user's own Chrome profile: logins done here stay here (Hermes `user_data_dir` model).
pub fn default_profile_dir(app_data_dir: &Path) -> PathBuf {
  app_data_dir.join("browser-profile")
}

/// Command-line arguments for the browser (without the executable).
///
/// Deliberately absent: `--enable-automation` (it shows the "controlled by automated software" bar
/// and changes `navigator.webdriver`, which many sites treat as a bot signal) and
/// `--remote-debugging-port` (no TCP endpoint: CDP goes over the inherited pipe only).
pub fn browser_args(opts: &LaunchOptions) -> Vec<OsString> {
  let mut user_data_dir = OsString::from("--user-data-dir=");
  user_data_dir.push(opts.user_data_dir.as_os_str());
  let mut args = vec![
    user_data_dir,
    // CDP on fds 3 (commands in) and 4 (responses/events out), NUL-terminated JSON.
    "--remote-debugging-pipe".into(),
    // No welcome page, no "make me your default browser" prompt in the agent profile.
    "--no-first-run".into(),
    "--no-default-browser-check".into(),
    // Keep painting and running timers when the window is hidden or covered: the agent screen
    // streams a window the user does not see, and the agent must not be slowed down by it.
    "--disable-backgrounding-occluded-windows".into(),
    "--disable-renderer-backgrounding".into(),
    "--disable-background-timer-throttling".into(),
    // Chrome sets `navigator.webdriver = true` in every page as soon as it is remote-controlled,
    // `--remote-debugging-pipe` included (measured on Chrome 159). Google and GitHub sign-in read
    // it and refuse the browser as "not secure / not trusted". This switch keeps the value a normal
    // Chrome has; the shell still drives the browser only through its own pipe.
    "--disable-blink-features=AutomationControlled".into(),
  ];
  let (w, h) = opts.window_size;
  match opts.window {
    WindowMode::Visible => {}
    WindowMode::Offscreen => {
      args.push(format!("--window-size={w},{h}").into());
      // Far beyond any realistic multi-monitor layout, but still a valid window position.
      args.push("--window-position=-32000,-32000".into());
    }
    WindowMode::Headless => {
      args.push("--headless=new".into());
      args.push(format!("--window-size={w},{h}").into());
      args.push(HEADLESS_SCREEN.into());
    }
  }
  // Start on a blank page: tabs are opened by the shell through CDP.
  args.push("about:blank".into());
  args
}

/// A running browser started by [`launch`], with the two ends of the CDP pipe.
///
/// Dropping it kills the browser (and, on Windows, every process of its Job Object). Callers that
/// want a clean exit send `Browser.close` first and then call [`BrowserProcess::wait_timeout`].
pub struct BrowserProcess {
  /// Write end of the pipe the browser reads as fd 3. `None` once taken by [`Self::take_pipes`].
  to_browser: Option<File>,
  /// Read end of the pipe the browser writes as fd 4.
  from_browser: Option<File>,
  sys: sys::Process,
}

impl BrowserProcess {
  /// OS process id, for logs and diagnostics.
  pub fn pid(&self) -> u32 {
    self.sys.pid()
  }

  /// Hands the pipe ends to the CDP client: `(writer, reader)`. Returns `None` if already taken.
  pub fn take_pipes(&mut self) -> Option<(File, File)> {
    Some((self.to_browser.take()?, self.from_browser.take()?))
  }

  /// Waits up to `timeout` for the browser to exit; `true` if it has exited.
  pub fn wait_timeout(&mut self, timeout: Duration) -> bool {
    self.sys.wait_timeout(timeout)
  }

  /// Kills the browser immediately (no session restore cleanup). Idempotent.
  pub fn kill(&mut self) {
    self.sys.kill();
  }
}

impl Drop for BrowserProcess {
  fn drop(&mut self) {
    // Never leave an orphan browser holding the profile lock.
    self.sys.kill();
  }
}

/// Starts the browser described by `opts` with CDP on fds 3/4.
///
/// Errors: the executable cannot be started, or the OS refused the pipes. A browser that starts
/// but rejects remote debugging (enterprise policy `RemoteDebuggingAllowed=false`) is detected
/// later, when the first CDP call gets no answer.
pub fn launch(opts: &LaunchOptions) -> io::Result<BrowserProcess> {
  std::fs::create_dir_all(&opts.user_data_dir)?;
  let args = browser_args(opts);
  let (sys, to_browser, from_browser) = sys::spawn(&opts.executable, &args)?;
  log::info!("agent browser started: {} (pid {})", opts.executable.display(), sys.pid());
  Ok(BrowserProcess { to_browser: Some(to_browser), from_browser: Some(from_browser), sys })
}

/// Quotes one argument for a Windows command line so that the MSVC CRT parser (used by Chromium's
/// `CommandLineToArgvW`-compatible parsing) gives it back unchanged: wrap in quotes when it has
/// spaces/tabs/quotes, double the backslashes that precede a quote or the closing quote.
/// Reference: "Parsing C++ command-line arguments" in the Microsoft C++ docs.
#[cfg_attr(not(windows), allow(dead_code))]
fn quote_windows_arg(arg: &str) -> String {
  if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\u{b}', '"']) {
    return arg.to_string();
  }
  let mut out = String::with_capacity(arg.len() + 2);
  out.push('"');
  let mut backslashes = 0usize;
  for c in arg.chars() {
    match c {
      '\\' => backslashes += 1,
      '"' => {
        // Backslashes before a literal quote are doubled, plus one to escape the quote itself.
        out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
        out.push('"');
        backslashes = 0;
      }
      _ => {
        out.extend(std::iter::repeat_n('\\', backslashes));
        out.push(c);
        backslashes = 0;
      }
    }
  }
  // Trailing backslashes are doubled so they do not escape the closing quote.
  out.extend(std::iter::repeat_n('\\', backslashes * 2));
  out.push('"');
  out
}

#[cfg(windows)]
mod sys {
  //! Win32 spawn: the Rust standard library cannot give a child extra inherited handles as CRT
  //! fds 3 and 4, so the process is created with `CreateProcessW` directly, passing the handles in
  //! `STARTUPINFOW.lpReserved2` in the layout the Microsoft CRT reads at startup (the same trick
  //! used by libuv/Node and therefore by Playwright and Puppeteer for `--remote-debugging-pipe`).

  use std::ffi::OsString;
  use std::fs::File;
  use std::io;
  use std::os::windows::ffi::OsStrExt;
  use std::os::windows::io::FromRawHandle;
  use std::path::Path;
  use std::ptr::{null, null_mut};
  use std::time::Duration;

  use windows_sys::Win32::Foundation::{
    CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
    SetHandleInformation, WAIT_OBJECT_0,
  };
  use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
  use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
  };
  use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
  };
  use windows_sys::Win32::System::Pipes::CreatePipe;
  use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT,
    InitializeProcThreadAttributeList, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROCESS_INFORMATION,
    ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, TerminateProcess,
    UpdateProcThreadAttribute, WaitForSingleObject,
  };

  /// CRT per-fd flags (`ioinfo` in the UCRT sources): the fd is open (`FOPEN`), is a pipe
  /// (`FPIPE`) or a character device (`FDEV`, used for the NUL device on fds 0-2).
  const FOPEN: u8 = 0x01;
  const FPIPE: u8 = 0x08;
  const FDEV: u8 = 0x40;

  /// Owned Win32 handle, closed on drop. Keeps every early-return path in [`spawn`] leak-free.
  struct Handle(HANDLE);

  impl Handle {
    fn raw(&self) -> HANDLE {
      self.0
    }
    /// Gives up ownership (the handle will be wrapped in a `File` or closed elsewhere).
    fn into_raw(self) -> HANDLE {
      let h = self.0;
      std::mem::forget(self);
      h
    }
  }

  impl Drop for Handle {
    fn drop(&mut self) {
      if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
        // SAFETY: we own the handle and nobody else closes it.
        unsafe { CloseHandle(self.0) };
      }
    }
  }

  // SAFETY: Win32 process and job handles may be used from any thread.
  unsafe impl Send for Handle {}
  unsafe impl Sync for Handle {}

  /// The running browser: its process handle and the kill-on-close Job Object.
  pub struct Process {
    process: Handle,
    /// Closing the last handle to this job kills every process in it (the browser and its
    /// renderers), including when the shell itself crashes. `None` if the job could not be set up.
    _job: Option<Handle>,
    pid: u32,
  }

  impl Process {
    pub fn pid(&self) -> u32 {
      self.pid
    }

    pub fn wait_timeout(&mut self, timeout: Duration) -> bool {
      let ms = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX - 1);
      // SAFETY: valid process handle owned by self.
      unsafe { WaitForSingleObject(self.process.raw(), ms) == WAIT_OBJECT_0 }
    }

    pub fn kill(&mut self) {
      if !self.wait_timeout(Duration::ZERO) {
        // SAFETY: valid process handle; failure (already exiting) is harmless.
        unsafe { TerminateProcess(self.process.raw(), 1) };
      }
    }
  }

  fn last_error(context: &str) -> io::Error {
    let err = io::Error::last_os_error();
    io::Error::new(err.kind(), format!("{context}: {err}"))
  }

  fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
  }

  /// Builds the `lpReserved2` blob the CRT reads at startup to rebuild its fd table:
  /// `u32 count`, then `count` flag bytes, then `count` HANDLE values, packed without padding.
  pub(super) fn crt_fd_blob(fds: &[(u8, HANDLE)]) -> Vec<u8> {
    let count = fds.len();
    let mut blob = Vec::with_capacity(4 + count + count * size_of::<HANDLE>());
    blob.extend_from_slice(&(count as u32).to_le_bytes());
    blob.extend(fds.iter().map(|(flags, _)| *flags));
    for (_, handle) in fds {
      blob.extend_from_slice(&(*handle as usize).to_le_bytes());
    }
    blob
  }

  /// Anonymous pipe; both ends start non-inheritable (see the race note in [`spawn`]).
  fn pipe() -> io::Result<(Handle, Handle)> {
    let mut read: HANDLE = null_mut();
    let mut write: HANDLE = null_mut();
    // SAFETY: out-pointers are valid; default security, default buffer size.
    if unsafe { CreatePipe(&mut read, &mut write, null(), 0) } == 0 {
      return Err(last_error("CreatePipe"));
    }
    Ok((Handle(read), Handle(write)))
  }

  fn set_inheritable(h: &Handle) -> io::Result<()> {
    // SAFETY: valid handle owned by the caller.
    if unsafe { SetHandleInformation(h.raw(), HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
      return Err(last_error("SetHandleInformation"));
    }
    Ok(())
  }

  /// Kill-on-close Job Object. Failure is not fatal (the browser still works, it only would not
  /// die with a crashed shell), so the caller logs it and goes on.
  fn kill_on_close_job() -> io::Result<Handle> {
    // SAFETY: anonymous job, default security.
    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
      return Err(last_error("CreateJobObjectW"));
    }
    let job = Handle(job);
    // SAFETY: zeroed is a valid initial value for this plain C struct.
    let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: info is a valid struct of the declared class and size.
    let ok = unsafe {
      SetInformationJobObject(
        job.raw(),
        JobObjectExtendedLimitInformation,
        (&raw const info).cast(),
        size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
      )
    };
    if ok == 0 {
      return Err(last_error("SetInformationJobObject"));
    }
    Ok(job)
  }

  /// Spawns `exe args` with CDP pipes on CRT fds 3 (browser reads) and 4 (browser writes) and
  /// stdin/stdout/stderr on the NUL device. Returns the process and our ends `(writer, reader)`.
  pub fn spawn(exe: &Path, args: &[OsString]) -> io::Result<(Process, File, File)> {
    // Pipe 1: we write commands, the browser reads them on fd 3.
    let (child_in, our_writer) = pipe()?;
    // Pipe 2: the browser writes responses/events on fd 4, we read them.
    let (our_reader, child_out) = pipe()?;

    // NUL device for fds 0-2: the browser's console output is not used, and a closed stdio handle
    // makes some Chromium builds log errors on startup.
    let sa = SECURITY_ATTRIBUTES {
      nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
      lpSecurityDescriptor: null_mut(),
      bInheritHandle: 1,
    };
    let nul_name = wide(std::ffi::OsStr::new("NUL"));
    // SAFETY: valid NUL-terminated name and security attributes.
    let nul = Handle(unsafe {
      CreateFileW(
        nul_name.as_ptr(),
        GENERIC_READ | GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        &sa,
        OPEN_EXISTING,
        0,
        null_mut(),
      )
    });
    if nul.raw() == INVALID_HANDLE_VALUE {
      return Err(last_error("CreateFileW(NUL)"));
    }

    // Only the child's ends become inheritable, right before CreateProcessW. A process spawned
    // concurrently by another thread with bInheritHandles=TRUE (e.g. std::process for pi) could
    // still grab them in this short window; the explicit handle list below keeps the browser from
    // inheriting anything else of ours.
    set_inheritable(&child_in)?;
    set_inheritable(&child_out)?;

    let blob = crt_fd_blob(&[
      (FOPEN | FDEV, nul.raw()),
      (FOPEN | FDEV, nul.raw()),
      (FOPEN | FDEV, nul.raw()),
      (FOPEN | FPIPE, child_in.raw()),
      (FOPEN | FPIPE, child_out.raw()),
    ]);

    // Restrict inheritance to exactly these handles (PROC_THREAD_ATTRIBUTE_HANDLE_LIST).
    let inherit = [nul.raw(), child_in.raw(), child_out.raw()];
    let mut attr_size = 0usize;
    // SAFETY: size query call, documented to fail with ERROR_INSUFFICIENT_BUFFER.
    unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size) };
    // usize-aligned buffer: the attribute list contains pointers.
    let mut attr_buf = vec![0usize; attr_size.div_ceil(size_of::<usize>())];
    let attr_list = attr_buf.as_mut_ptr().cast();
    // SAFETY: buffer of the size returned above.
    if unsafe { InitializeProcThreadAttributeList(attr_list, 1, 0, &mut attr_size) } == 0 {
      return Err(last_error("InitializeProcThreadAttributeList"));
    }
    /// Deletes the attribute list on every exit path.
    struct AttrList(*mut core::ffi::c_void);
    impl Drop for AttrList {
      fn drop(&mut self) {
        // SAFETY: initialized above and not yet deleted.
        unsafe { DeleteProcThreadAttributeList(self.0) };
      }
    }
    let _attr_guard = AttrList(attr_list);
    // SAFETY: `inherit` outlives CreateProcessW below.
    let ok = unsafe {
      UpdateProcThreadAttribute(
        attr_list,
        0,
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
        inherit.as_ptr().cast(),
        size_of_val(&inherit),
        null_mut(),
        null(),
      )
    };
    if ok == 0 {
      return Err(last_error("UpdateProcThreadAttribute"));
    }

    // SAFETY: zeroed is a valid initial value for these plain C structs.
    let mut si: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    si.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = nul.raw();
    si.StartupInfo.hStdOutput = nul.raw();
    si.StartupInfo.hStdError = nul.raw();
    si.StartupInfo.cbReserved2 = blob.len() as u16;
    si.StartupInfo.lpReserved2 = blob.as_ptr().cast_mut();
    si.lpAttributeList = attr_list;

    // Command line: quoted executable followed by quoted arguments.
    let mut cmdline = super::quote_windows_arg(&exe.to_string_lossy());
    for arg in args {
      cmdline.push(' ');
      cmdline.push_str(&super::quote_windows_arg(&arg.to_string_lossy()));
    }
    let mut cmdline_w = wide(std::ffi::OsStr::new(&cmdline));
    let exe_w = wide(exe.as_os_str());

    // SAFETY: zeroed is valid for PROCESS_INFORMATION (output struct).
    let mut pi: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    // Created suspended so it is inside the Job Object before it can start any renderer.
    // SAFETY: all pointers are valid for the duration of the call.
    let ok = unsafe {
      CreateProcessW(
        exe_w.as_ptr(),
        cmdline_w.as_mut_ptr(),
        null(),
        null(),
        1,
        CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
        null(),
        null(),
        &si.StartupInfo,
        &mut pi,
      )
    };
    if ok == 0 {
      return Err(last_error(&format!("CreateProcessW({})", exe.display())));
    }
    let process = Handle(pi.hProcess);
    let thread = Handle(pi.hThread);

    let job = match kill_on_close_job() {
      Ok(job) => {
        // SAFETY: both handles are valid.
        if unsafe { AssignProcessToJobObject(job.raw(), process.raw()) } == 0 {
          log::warn!(
            "agent browser not in a Job Object: {}",
            last_error("AssignProcessToJobObject")
          );
          None
        } else {
          Some(job)
        }
      }
      Err(e) => {
        log::warn!("agent browser not in a Job Object: {e}");
        None
      }
    };

    // SAFETY: valid thread handle of the suspended main thread.
    if unsafe { ResumeThread(thread.raw()) } == u32::MAX {
      let err = last_error("ResumeThread");
      // SAFETY: valid process handle.
      unsafe { TerminateProcess(process.raw(), 1) };
      return Err(err);
    }
    drop(thread);

    // The child has its own copies now: closing ours is what lets each side see EOF when the
    // other one goes away.
    drop(child_in);
    drop(child_out);
    drop(nul);

    // SAFETY: we own these handles; File takes over closing them.
    let writer = unsafe { File::from_raw_handle(our_writer.into_raw()) };
    let reader = unsafe { File::from_raw_handle(our_reader.into_raw()) };
    Ok((Process { process, _job: job, pid: pi.dwProcessId }, writer, reader))
  }
}

#[cfg(unix)]
mod sys {
  //! POSIX spawn: `std::process::Command` with a `pre_exec` hook that moves our pipe ends to
  //! fds 3 and 4 in the child (the layout `--remote-debugging-pipe` expects).

  use std::ffi::OsString;
  use std::fs::File;
  use std::io;
  use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
  use std::os::unix::process::CommandExt;
  use std::path::Path;
  use std::process::{Child, Command, Stdio};
  use std::time::{Duration, Instant};

  pub struct Process {
    child: Child,
  }

  impl Process {
    pub fn pid(&self) -> u32 {
      self.child.id()
    }

    pub fn wait_timeout(&mut self, timeout: Duration) -> bool {
      // std has no timed wait: poll, which is fine for the few seconds of a shutdown.
      let deadline = Instant::now() + timeout;
      loop {
        if matches!(self.child.try_wait(), Ok(Some(_)) | Err(_)) {
          return true;
        }
        if Instant::now() >= deadline {
          return false;
        }
        std::thread::sleep(Duration::from_millis(50));
      }
    }

    pub fn kill(&mut self) {
      if !self.wait_timeout(Duration::ZERO) {
        let _ = self.child.kill();
        let _ = self.child.wait();
      }
    }
  }

  /// Pipe with both ends close-on-exec (only the dup2'd copies on 3/4 survive the exec).
  fn pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0; 2];
    // SAFETY: valid 2-element array.
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
      return Err(io::Error::last_os_error());
    }
    // SAFETY: pipe() just returned these fds and nothing else owns them.
    let (r, w) = unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    for fd in [&r, &w] {
      // SAFETY: valid fd. macOS has no pipe2(O_CLOEXEC), hence the separate fcntl.
      if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } != 0 {
        return Err(io::Error::last_os_error());
      }
    }
    Ok((r, w))
  }

  pub fn spawn(exe: &Path, args: &[OsString]) -> io::Result<(Process, File, File)> {
    let (child_in, our_writer) = pipe()?;
    let (our_reader, child_out) = pipe()?;
    let (in_fd, out_fd) = (child_in.as_raw_fd(), child_out.as_raw_fd());

    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // SAFETY: the hook only calls async-signal-safe functions (fcntl, dup2, prctl).
    unsafe {
      cmd.pre_exec(move || {
        // Move both fds above 4 first, so dup2 onto 3/4 cannot clobber one with the other.
        let hi_in = libc::fcntl(in_fd, libc::F_DUPFD, 5);
        let hi_out = libc::fcntl(out_fd, libc::F_DUPFD, 5);
        if hi_in < 0 || hi_out < 0 {
          return Err(io::Error::last_os_error());
        }
        // dup2 clears FD_CLOEXEC on the target, so 3 and 4 survive the exec.
        if libc::dup2(hi_in, 3) < 0 || libc::dup2(hi_out, 4) < 0 {
          return Err(io::Error::last_os_error());
        }
        // Linux: kill the browser if the shell dies without closing it.
        #[cfg(target_os = "linux")]
        libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
        Ok(())
      });
    }
    let child = cmd.spawn()?;
    drop(child_in);
    drop(child_out);
    Ok((Process { child }, File::from(our_writer), File::from(our_reader)))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The product rule "Chrome wins over Edge" must hold even when Edge sits in an earlier root
  /// (Edge in Program Files (x86), Chrome in the per-user LOCALAPPDATA install).
  #[test]
  fn chrome_preferred_over_edge_on_windows() {
    let list = windows_candidates(
      Some(PathBuf::from(r"C:\PF")),
      Some(PathBuf::from(r"C:\PF86")),
      Some(PathBuf::from(r"C:\Local")),
    );
    let chrome = PathBuf::from(r"C:\Local").join(r"Google\Chrome\Application\chrome.exe");
    let edge = PathBuf::from(r"C:\PF86").join(r"Microsoft\Edge\Application\msedge.exe");
    let found = pick_first_existing(&list, |p| p == chrome || p == edge).unwrap();
    assert_eq!(found.kind, BrowserKind::Chrome);
    assert_eq!(found.executable, chrome);
  }

  /// Without Chrome, Edge is chosen before Brave; with nothing installed the result is `None`.
  #[test]
  fn falls_back_in_preference_order() {
    let list =
      windows_candidates(Some(PathBuf::from(r"C:\PF")), Some(PathBuf::from(r"C:\PF86")), None);
    // Compare as strings, not with `Path::ends_with`: the candidates use Windows `\` separators,
    // which on Linux/macOS are not separators, so component-wise matching would never find a
    // `msedge.exe` component and the test would fail on non-Windows CI.
    let found = pick_first_existing(&list, |p| {
      let s = p.to_string_lossy();
      s.ends_with("msedge.exe") || s.ends_with("brave.exe")
    })
    .unwrap();
    assert_eq!(found.kind, BrowserKind::Edge);
    assert!(pick_first_existing(&list, |_| false).is_none());
  }

  /// Every kind is listed on macOS and Linux too, Chrome first.
  #[test]
  fn other_platforms_list_chrome_first() {
    let mac = macos_candidates(Some(PathBuf::from("/Users/a")));
    assert_eq!(mac.first().unwrap().0, BrowserKind::Chrome);
    let linux = linux_candidates(Some(OsString::from("/usr/bin")));
    assert_eq!(linux.first().unwrap().0, BrowserKind::Chrome);
    assert!(linux.iter().any(|(k, _)| *k == BrowserKind::Chromium));
  }

  /// The launch flags required by the plan are present and the forbidden ones are not.
  #[test]
  fn launch_flags() {
    let opts = LaunchOptions {
      executable: PathBuf::from("chrome"),
      user_data_dir: PathBuf::from("/data/browser-profile"),
      window: WindowMode::Offscreen,
      window_size: (1280, 800),
    };
    let args: Vec<String> =
      browser_args(&opts).iter().map(|a| a.to_string_lossy().into_owned()).collect();
    for required in [
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--disable-blink-features=AutomationControlled",
      "--window-position=-32000,-32000",
    ] {
      assert!(args.iter().any(|a| a == required), "missing {required}");
    }
    assert!(
      args.iter().any(|a| a.starts_with("--user-data-dir=") && a.ends_with("browser-profile"))
    );
    assert!(!args.iter().any(|a| a.contains("enable-automation") || a.contains("debugging-port")));
    assert!(!args.iter().any(|a| a.starts_with("--headless")));

    // Headless: no window, a realistic screen, never an off-screen position.
    let headless: Vec<String> =
      browser_args(&LaunchOptions { window: WindowMode::Headless, ..opts })
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    for required in ["--headless=new", "--window-size=1280,800", HEADLESS_SCREEN] {
      assert!(headless.iter().any(|a| a == required), "missing {required}");
    }
    assert!(!headless.iter().any(|a| a.starts_with("--window-position")));
  }

  /// Windows command-line quoting round-trips the tricky cases (spaces in the profile path under
  /// "OneDrive - AION", embedded quotes, trailing backslashes).
  #[test]
  fn windows_quoting() {
    assert_eq!(quote_windows_arg("--no-first-run"), "--no-first-run");
    assert_eq!(quote_windows_arg(""), "\"\"");
    assert_eq!(
      quote_windows_arg(r"--user-data-dir=C:\Users\a\OneDrive - AION\p"),
      r#""--user-data-dir=C:\Users\a\OneDrive - AION\p""#
    );
    assert_eq!(quote_windows_arg(r"a b\"), r#""a b\\""#);
    assert_eq!(quote_windows_arg(r#"say "hi""#), r#""say \"hi\"""#);
  }

  /// The CRT fd blob has the documented layout: count, flags, then pointer-sized handles.
  #[cfg(windows)]
  #[test]
  fn crt_fd_blob_layout() {
    let h = 0x1234usize as windows_sys::Win32::Foundation::HANDLE;
    let blob = sys::crt_fd_blob(&[(0x01, h), (0x09, h)]);
    assert_eq!(blob.len(), 4 + 2 + 2 * size_of::<usize>());
    assert_eq!(&blob[..4], &2u32.to_le_bytes());
    assert_eq!(&blob[4..6], &[0x01, 0x09]);
    assert_eq!(&blob[6..6 + size_of::<usize>()], &0x1234usize.to_le_bytes());
  }
}
