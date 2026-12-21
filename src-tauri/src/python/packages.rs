//! `sandbox_install`: extra Python packages for ONE chat, installed into its `.venv` only.
//!
//! Role: the agent may need a package the base set lacks (`seaborn`, `reportlab`...). It asks
//! for it with the `sandbox_install` tool (registered by `pi/extensions/aion-permissions.ts`); the
//! permission rule is in `permissions/mod.rs` ([`validate`] runs there too), the installation here.
//! Neither the user's system Python nor the shared environment is ever touched.
//!
//! Two steps, because uv does not see the packages a chat reaches through its `.pth` (Fase 0): a
//! plain `uv pip install` would reinstall pandas and numpy into the chat, without bytecode.
//!
//! 1. Resolution: `uv pip compile -c shared-constraints.txt`. The versions of the shared
//!    environment become constraints, so a package that wants another one (`numpy<2`) fails HERE
//!    with uv's own message, returned to the model, and never lands half-installed.
//! 2. Installation: `uv pip install --no-deps --compile-bytecode` of the resolved packages that the
//!    shared environment does not already have (`seaborn` installs only seaborn, ~2 s).
//!
//! Both steps take wheels only (`--only-binary :all:`): a source distribution would run its
//! `setup.py` at install time. `uv pip check` is never used on the chat `.venv` alone: it does not
//! see the shared environment and reports false missing dependencies.
//!
//! Used by: `permissions/mod.rs` ([`validate`]), `permissions/gate.rs` ([`install`]).

use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use super::{PythonEnvs, session, shared::SharedEnv, venv_python};
use crate::layout;

/// Packages never installed, whatever the mode: aligned with `FORBIDDEN_PACKAGES` of
/// `scripts/check_project_constraints.py` (licences incompatible with a closed-source product,
/// CLAUDE.md; a test keeps the two lists in step). `pymupdfb` is PyMuPDF's binary half.
///
/// Open decision (docs/piano-sandbox-agente.md, point 4): whether the licence constraint also
/// covers packages installed at runtime on the user's request. Until it is taken this minimal
/// blocklist is the deliberate choice; an allowlist or a licence check of the wheel's metadata
/// would replace it.
pub const BLOCKED: &[&str] =
  &["pymupdf", "pymupdf4llm", "pymupdf-layout", "pymupdfb", "poppler", "unsloth"];

/// At most this many packages per call: a longer list is not something to approve on one card.
const MAX_PACKAGES: usize = 20;
/// Longest accepted requirement (`name[extra]>=1.2,<2`).
const MAX_SPEC_LEN: usize = 100;
/// Longest wait for the shared environment the resolution depends on (its first installation).
const SHARED_WAIT: Duration = Duration::from_secs(1800);
/// Longest a resolution or an installation may take.
const UV_TIMEOUT: Duration = Duration::from_secs(900);

/// PyPI's normalized form of a project name (PEP 503): lower case, runs of `-_.` become `-`.
pub fn normalize(name: &str) -> String {
  let mut out = String::with_capacity(name.len());
  for c in name.chars() {
    if matches!(c, '-' | '_' | '.') {
      if !out.ends_with('-') {
        out.push('-');
      }
    } else {
      out.push(c.to_ascii_lowercase());
    }
  }
  out
}

/// The project name at the start of a requirement (`Seaborn>=0.13` -> `Seaborn`).
fn project_name(spec: &str) -> &str {
  let end = spec.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')));
  &spec[..end.unwrap_or(spec.len())]
}

/// True for a name of [`BLOCKED`], in any spelling (`PyMuPDF`, `pymupdf_layout`...).
pub fn is_blocked(name: &str) -> bool {
  let n = normalize(name);
  BLOCKED.contains(&n.as_str())
}

/// Checks the `packages` argument of `sandbox_install` and returns the requirements, trimmed.
///
/// Only plain requirements from the index are accepted: a name, optional extras and version
/// bounds. Refused: options (`--index-url`, which would also smuggle arguments into uv), URLs,
/// local paths, environment markers, and the [`BLOCKED`] packages. The error goes to the model.
pub fn validate(packages: &Value) -> Result<Vec<String>, String> {
  let list = packages.as_array().ok_or("`packages` must be a list of package names")?;
  if list.is_empty() || list.len() > MAX_PACKAGES {
    return Err(format!("give between 1 and {MAX_PACKAGES} packages"));
  }
  let mut out = Vec::with_capacity(list.len());
  for item in list {
    let spec = item.as_str().ok_or("every package must be a string")?.trim();
    let allowed = |c: char| c.is_ascii_alphanumeric() || "-_.[],<>=!~* ".contains(c);
    let starts_well = spec.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
    if spec.len() > MAX_SPEC_LEN || !starts_well || !spec.chars().all(allowed) {
      return Err(format!(
        "{spec:?} is not a plain package requirement (name, extras, version bounds); URLs, paths and options are not allowed"
      ));
    }
    if is_blocked(project_name(spec)) {
      return Err(format!(
        "{} cannot be installed: its licence is not allowed in AION Desktop",
        project_name(spec)
      ));
    }
    out.push(spec.to_string());
  }
  Ok(out)
}

/// `name==version` lines of a requirements text (uv's `compile` output or `pip freeze`), as
/// (normalized name, line). Comments, blank lines and anything else are skipped.
fn pinned(text: &str) -> Vec<(String, String)> {
  text
    .lines()
    .map(str::trim)
    .filter(|l| !l.is_empty() && !l.starts_with('#'))
    .filter_map(|l| l.split_once("==").map(|(name, _)| (normalize(name.trim()), l.to_string())))
    .collect()
}

/// Installs `specs` (already [`validate`]d) into the `.venv` of chat `session_dir`. Returns the
/// text for the model: what was installed and what was already there. Blocking, may take minutes.
pub fn install(
  envs: &std::sync::Arc<PythonEnvs>,
  session_dir: &str,
  specs: &[String],
) -> Result<String, String> {
  if envs.uv.is_none() {
    return Err("Python packages cannot be installed: uv is not available on this computer".into());
  }
  // The resolution needs the shared versions: start (or wait for) the base set first.
  SharedEnv::ensure_started(envs);
  envs.shared.wait_ready(SHARED_WAIT)?;
  let venv = session::ensure_venv(envs, session_dir)?;
  let python = venv_python(&venv);

  // 1. Resolution against the shared versions.
  let tmp = layout::tmp_dir(&envs.data, session_dir).map_err(|e| e.message)?;
  std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
  let input = tmp.join(format!("aion-install-{}.in", uuid::Uuid::new_v4().simple()));
  std::fs::write(&input, format!("{}\n", specs.join("\n"))).map_err(|e| e.to_string())?;
  let constraints = layout::shared_constraints_file(&envs.data);
  let resolved = resolve(envs, &input, &constraints, &python);
  let _ = std::fs::remove_file(&input);
  let resolved = resolved?;

  // A dependency can be blocked even when the requested package is not.
  if let Some((name, _)) = resolved.iter().find(|(n, _)| is_blocked(n)) {
    return Err(format!(
      "the request needs {name}, whose licence is not allowed in AION Desktop: nothing was installed"
    ));
  }
  let shared: BTreeSet<String> = std::fs::read_to_string(&constraints)
    .map(|t| pinned(&t).into_iter().map(|(n, _)| n).collect())
    .unwrap_or_default();
  let (present, missing): (Vec<_>, Vec<_>) =
    resolved.into_iter().partition(|(name, _)| shared.contains(name));
  let present: Vec<String> = present.into_iter().map(|(_, line)| line).collect();
  if missing.is_empty() {
    return Ok(format!(
      "Nothing to install: already available in the base environment ({}).",
      present.join(", ")
    ));
  }

  // 2. Only what is missing, without dependencies (they were all resolved above).
  let lines: Vec<String> = missing.into_iter().map(|(_, line)| line).collect();
  let mut cmd = envs.uv_command().ok_or("uv is not available")?;
  cmd.args(["pip", "install", "--quiet", "--python"]).arg(&python);
  cmd.args(["--no-deps", "--only-binary", ":all:", "--compile-bytecode"]);
  cmd.args(&lines);
  match super::run(cmd, UV_TIMEOUT) {
    Ok(out) if out.code == 0 => {}
    Ok(out) => return Err(format!("installation failed:\n{}", out.tail(3000))),
    Err(e) => return Err(format!("installation failed: {e}")),
  }
  let mut text = format!("Installed in this chat's Python environment: {}.", lines.join(", "));
  if !present.is_empty() {
    text.push_str(&format!(" Already in the base environment: {}.", present.join(", ")));
  }
  Ok(text)
}

/// Step 1: `uv pip compile` of `input` with the shared versions as constraints. Returns the
/// resolved `name==version` lines, or uv's message (a conflict, a package without wheels).
fn resolve(
  envs: &PythonEnvs,
  input: &Path,
  constraints: &Path,
  python: &Path,
) -> Result<Vec<(String, String)>, String> {
  let mut cmd = envs.uv_command().ok_or("uv is not available")?;
  cmd.args(["pip", "compile", "--quiet", "--no-header", "--no-annotate", "--only-binary", ":all:"]);
  cmd.arg("--python").arg(python);
  if constraints.is_file() {
    cmd.arg("--constraint").arg(constraints);
  }
  cmd.arg(input);
  match super::run(cmd, UV_TIMEOUT) {
    Ok(out) if out.code == 0 => Ok(pinned(&out.stdout)),
    Ok(out) => Err(format!(
      "these packages cannot be installed next to the base environment:\n{}",
      out.tail(3000)
    )),
    Err(e) => Err(format!("package resolution failed: {e}")),
  }
}

#[cfg(test)]
mod tests {
  use serde_json::json;

  use super::*;

  /// Scenario: plain requirements pass (trimmed); options, URLs, paths, markers, empty or too
  /// long lists are refused with a reason for the model.
  #[test]
  fn validate_accepts_only_plain_requirements() {
    let ok = validate(&json!(["seaborn", " reportlab>=4,<5 ", "requests[socks]==2.32.3"])).unwrap();
    assert_eq!(ok, ["seaborn", "reportlab>=4,<5", "requests[socks]==2.32.3"]);
    for bad in [
      json!("seaborn"),
      json!([]),
      json!([1]),
      json!(["--index-url=http://evil"]),
      json!(["-r req.txt"]),
      json!(["pkg @ https://x/y.whl"]),
      json!(["./local.whl"]),
      json!(["C:\\x\\y.whl"]),
      json!(["x; sys_platform=='win32'"]),
      json!([""]),
      json!(["a".repeat(101)]),
      json!(vec!["a"; 21]),
    ] {
      assert!(validate(&bad).is_err(), "{bad}");
    }
  }

  /// Scenario: the blocked packages are refused in any spelling and with version bounds.
  #[test]
  fn blocked_packages_are_refused_in_any_spelling() {
    for name in ["PyMuPDF", "pymupdf4llm==0.3.4", "pymupdf_layout", "PyMuPDF.Layout", "unsloth>=1"]
    {
      let err = validate(&json!([name])).unwrap_err();
      assert!(err.contains("licence"), "{name}: {err}");
    }
    assert!(!is_blocked("pymupdf-tools-but-not") && validate(&json!(["pdfplumber"])).is_ok());
  }

  /// Scenario: the Rust blocklist covers every package the CI forbids
  /// (`FORBIDDEN_PACKAGES` in `scripts/check_project_constraints.py`).
  #[test]
  fn blocklist_matches_the_ci_constraints() {
    let script = include_str!("../../../scripts/check_project_constraints.py");
    let line = script.lines().find(|l| l.starts_with("FORBIDDEN_PACKAGES")).unwrap();
    let names: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
    assert!(!names.is_empty());
    for name in names {
      assert!(is_blocked(name), "{name} is forbidden by the CI but not by sandbox_install");
    }
  }

  /// Scenario: uv's outputs are read as normalized names with their pinned line; comments and
  /// annotations are ignored.
  #[test]
  fn pinned_lines_are_parsed() {
    let text = "# header\nseaborn==0.13.2\n    # via x\nPillow==11.0.0\n\nweird line\n";
    assert_eq!(
      pinned(text),
      [
        ("seaborn".to_string(), "seaborn==0.13.2".to_string()),
        ("pillow".into(), "Pillow==11.0.0".into())
      ]
    );
    assert_eq!(normalize("Python__Docx.x"), "python-docx-x");
  }

  /// Scenario: without uv the tool answers with a clear reason, without waiting.
  #[test]
  fn without_uv_nothing_is_installed() {
    let d = crate::plugins::manifest::tests::Tmp::new("packages-nouv");
    let envs = std::sync::Arc::new(PythonEnvs::with_uv(d.0.clone(), None));
    let err = install(&envs, "c1", &["seaborn".into()]).unwrap_err();
    assert!(err.contains("uv is not available"), "{err}");
  }

  /// Scenario (real uv): `seaborn` resolves against the shared versions and installs alone in
  /// the chat (numpy, pandas and matplotlib come from the shared environment); a conflict with the
  /// shared numpy fails at resolution and installs nothing.
  #[test]
  #[ignore = "needs uv and the network, downloads ~330 MB"]
  fn real_install_adds_only_what_is_missing() {
    let d = crate::plugins::manifest::tests::Tmp::new("packages-real");
    let envs = PythonEnvs::new(d.0.clone(), None);
    let text = install(&envs, "c1", &["seaborn".into()]).unwrap();
    assert!(text.contains("seaborn=="), "{text}");
    let site = super::super::site_packages(&layout::venv_dir(&d.0, "c1").unwrap()).unwrap();
    assert!(site.join("seaborn").is_dir());
    assert!(!site.join("numpy").exists(), "numpy must come from the shared environment");
    let err = install(&envs, "c1", &["numpy<2".into()]).unwrap_err();
    assert!(err.contains("cannot be installed next to the base environment"), "{err}");
    super::super::shared::make_writable(envs.shared.dir());
  }
}
