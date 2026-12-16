//! Per-launch options chosen by the user in the "Advanced" dialog, and their translation into
//! each engine's command-line flags.
//!
//! Role: the WebView only sends *names from closed lists and small numbers* (never paths or free
//! text). This module validates them against the engine of the model and turns them into the
//! exact flags that engine understands, so a typo or a hostile value can never become an
//! arbitrary command-line argument. The draft model (speculative decoding) is referenced by
//! catalog id; `mod.rs` resolves it to a file inside the models folder before calling here.
//! Used by: `mod.rs` (`models_runtime_start`) and `runtime.rs` (`Launch` carries the flags).
//!
//! Flags were checked against the installed engines' own `--help` (llama.cpp b13304, Strata 0.2.31).

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::engines::Engine;

/// KV-cache precision: less memory for a longer context, at a small cost in quality.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KvCache {
  F16,
  Q8,
  Q4,
}

/// Three-state switch shared by flash attention (llama.cpp) and the MTP layer (Strata).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Switch {
  Auto,
  On,
  Off,
}

impl Switch {
  fn flag(self) -> &'static str {
    match self {
      Switch::Auto => "auto",
      Switch::On => "on",
      Switch::Off => "off",
    }
  }
}

/// Speculative decoding of llama.cpp (`--spec-type`): a cheap guesser proposes several tokens and
/// the model verifies them in one pass, so answers are the same but faster.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Speculative {
  None,
  /// A small draft model proposes the tokens (needs `draft_model`).
  DraftSimple,
  /// The model's own multi-token-prediction layer proposes them (model must have one).
  DraftMtp,
  /// DFlash 2 drafter (needs `draft_model` holding the drafter).
  DraftDflash2,
  /// No model needed: repeats of text already in the conversation are guessed.
  NgramMod,
}

impl Speculative {
  fn flag(self) -> &'static str {
    match self {
      Speculative::None => "none",
      Speculative::DraftSimple => "draft-simple",
      Speculative::DraftMtp => "draft-mtp",
      Speculative::DraftDflash2 => "draft-dflash2",
      Speculative::NgramMod => "ngram-mod",
    }
  }

  fn needs_draft_model(self) -> bool {
    matches!(self, Speculative::DraftSimple | Speculative::DraftDflash2)
  }
}

/// Strata's drafter (`--drafting`); its own default (`auto`) picks the best one per model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Drafting {
  Auto,
  Mtp,
  Dflash2,
  Off,
}

impl Drafting {
  fn flag(self) -> &'static str {
    match self {
      Drafting::Auto => "auto",
      Drafting::Mtp => "mtp",
      Drafting::Dflash2 => "dflash2",
      Drafting::Off => "off",
    }
  }
}

/// How hard a Strata Qwen4 model thinks before answering (`--effort`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effort {
  Off,
  Low,
  High,
  Xhigh,
}

impl Effort {
  fn flag(self) -> &'static str {
    match self {
      Effort::Off => "off",
      Effort::Low => "low",
      Effort::High => "high",
      Effort::Xhigh => "xhigh",
    }
  }
}

/// The draft model for speculative decoding, by catalog id (never by path).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftRef {
  pub model_id: String,
  pub quant_id: String,
}

/// Everything the Advanced dialog can set. Every field is optional: unset means "the engine's own
/// default" (or, for `gpu_layers`, the placement AION computed), so an empty value is a plain launch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct LaunchOptions {
  /// Requests answered at the same time (llama.cpp slots / Strata `--parallel`).
  pub parallel: Option<u32>,
  /// KV-cache precision (llama.cpp `-ctk/-ctv`, Strata `--kv`).
  pub kv_cache: Option<KvCache>,
  /// llama.cpp only: flash attention.
  pub flash_attention: Option<Switch>,
  /// llama.cpp only: layers on the GPU, overriding AION's placement.
  pub gpu_layers: Option<u32>,
  /// llama.cpp only: CPU threads for generation.
  pub threads: Option<u32>,
  /// llama.cpp only: speculative decoding mode.
  pub speculative: Option<Speculative>,
  /// llama.cpp only: the guesser model, for the modes that need one.
  pub draft_model: Option<DraftRef>,
  /// llama.cpp only: tokens guessed per step.
  pub draft_max: Option<u32>,
  /// Strata only: which drafter guesses ahead.
  pub drafting: Option<Drafting>,
  /// Strata only: the model's MTP layer.
  pub mtp: Option<Switch>,
  /// Strata only: reasoning effort (Qwen4-35B-A3B).
  pub effort: Option<Effort>,
}

/// Error code the UI maps to a message (`invalid_options: <what>`).
fn bad(what: impl std::fmt::Display) -> String {
  format!("invalid_options: {what}")
}

fn in_range(name: &str, v: Option<u32>, lo: u32, hi: u32) -> Result<(), String> {
  match v {
    Some(x) if x < lo || x > hi => Err(bad(format_args!("{name} must be between {lo} and {hi}"))),
    _ => Ok(()),
  }
}

impl LaunchOptions {
  /// Checks ranges and that each field applies to `engine`. A field that cannot work on the
  /// engine is refused rather than ignored, so the user never believes a setting is active.
  pub fn validate(&self, engine: Engine) -> Result<(), String> {
    in_range("parallel", self.parallel, 1, 64)?;
    in_range("threads", self.threads, 1, 256)?;
    in_range("gpu_layers", self.gpu_layers, 0, 1000)?;
    in_range("draft_max", self.draft_max, 1, 64)?;

    let llama_only = [
      ("flash_attention", self.flash_attention.is_some()),
      ("gpu_layers", self.gpu_layers.is_some()),
      ("threads", self.threads.is_some()),
      ("speculative", self.speculative.is_some()),
      ("draft_model", self.draft_model.is_some()),
      ("draft_max", self.draft_max.is_some()),
    ];
    let strata_only = [
      ("drafting", self.drafting.is_some()),
      ("mtp", self.mtp.is_some()),
      ("effort", self.effort.is_some()),
    ];
    let not_for_engine: Vec<&str> = match engine {
      Engine::LlamaCpp => strata_only.iter().filter(|(_, set)| *set).map(|(n, _)| *n).collect(),
      Engine::Strata => llama_only.iter().filter(|(_, set)| *set).map(|(n, _)| *n).collect(),
      // oMLX takes none of the tunables above from AION (it manages batching itself).
      Engine::Omlx => llama_only
        .iter()
        .chain(strata_only.iter())
        .chain(
          [("parallel", self.parallel.is_some()), ("kv_cache", self.kv_cache.is_some())].iter(),
        )
        .filter(|(_, set)| *set)
        .map(|(n, _)| *n)
        .collect(),
    };
    if let Some(first) = not_for_engine.first() {
      return Err(bad(format_args!("{first} does not apply to {}", engine.name())));
    }

    // Speculative decoding: the modes that guess with a model need one, and a model needs a mode.
    if engine == Engine::LlamaCpp {
      let mode = self.speculative.unwrap_or(if self.draft_model.is_some() {
        Speculative::DraftSimple
      } else {
        Speculative::None
      });
      if mode.needs_draft_model() && self.draft_model.is_none() {
        return Err(bad("this speculative mode needs a draft model"));
      }
      if self.draft_model.is_some() && !mode.needs_draft_model() {
        return Err(bad("a draft model is only used by the draft-simple and draft-dflash2 modes"));
      }
    }
    Ok(())
  }

  /// Extra llama-server flags. `draft` is the resolved draft model file, when one was chosen.
  /// `gpu_layers` is handled by the caller (it replaces the computed `-ngl`).
  pub fn llama_args(&self, draft: Option<&Path>) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    let mut push = |flag: &str, value: String| {
      a.push(flag.to_owned());
      a.push(value);
    };
    if let Some(n) = self.parallel {
      push("--parallel", n.to_string());
    }
    if let Some(kv) = self.kv_cache {
      let t = match kv {
        KvCache::F16 => "f16",
        KvCache::Q8 => "q8_0",
        KvCache::Q4 => "q4_0",
      };
      push("--cache-type-k", t.to_owned());
      push("--cache-type-v", t.to_owned());
    }
    if let Some(s) = self.flash_attention {
      push("--flash-attn", s.flag().to_owned());
    }
    if let Some(n) = self.threads {
      push("--threads", n.to_string());
    }
    let mode = self.speculative.unwrap_or(if draft.is_some() {
      Speculative::DraftSimple
    } else {
      Speculative::None
    });
    if mode != Speculative::None {
      push("--spec-type", mode.flag().to_owned());
    }
    if let Some(path) = draft {
      push("--spec-draft-model", path.display().to_string());
    }
    if let Some(n) = self.draft_max {
      push("--spec-draft-n-max", n.to_string());
    }
    a
  }

  /// Extra `strata launch` flags.
  pub fn strata_args(&self) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    let mut push = |flag: &str, value: String| {
      a.push(flag.to_owned());
      a.push(value);
    };
    if let Some(kv) = self.kv_cache {
      // Strata's own names: int8 is its default (the 8-bit one), q4_0 halves the memory.
      let t = match kv {
        KvCache::F16 => "fp16",
        KvCache::Q8 => "int8",
        KvCache::Q4 => "q4_0",
      };
      push("--kv", t.to_owned());
    }
    if let Some(d) = self.drafting {
      push("--drafting", d.flag().to_owned());
    }
    if let Some(m) = self.mtp {
      push("--mtp", m.flag().to_owned());
    }
    if let Some(e) = self.effort {
      push("--effort", e.flag().to_owned());
    }
    a
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::path::PathBuf;

  fn draft() -> DraftRef {
    DraftRef { model_id: "d".into(), quant_id: "Q8_0".into() }
  }

  /// Scenario: nothing customised produces no extra flags and always validates.
  #[test]
  fn defaults_add_nothing() {
    let o = LaunchOptions::default();
    assert_eq!(o, LaunchOptions::default());
    for e in [Engine::LlamaCpp, Engine::Strata, Engine::Omlx] {
      assert!(o.validate(e).is_ok());
    }
    assert!(o.llama_args(None).is_empty() && o.strata_args().is_empty());
  }

  /// Scenario: the WebView sends unknown fields or out-of-range numbers; both are refused.
  #[test]
  fn rejects_unknown_fields_and_bad_ranges() {
    assert!(serde_json::from_str::<LaunchOptions>(r#"{"extra_args":"--evil"}"#).is_err());
    assert!(serde_json::from_str::<LaunchOptions>(r#"{"kv_cache":"q2"}"#).is_err());
    for bad in [
      LaunchOptions { parallel: Some(0), ..Default::default() },
      LaunchOptions { parallel: Some(65), ..Default::default() },
      LaunchOptions { draft_max: Some(0), ..Default::default() },
      LaunchOptions { threads: Some(0), ..Default::default() },
    ] {
      assert!(bad.validate(Engine::LlamaCpp).unwrap_err().starts_with("invalid_options:"));
    }
  }

  /// Scenario: a Strata-only setting on a GGUF model (and the reverse) is refused, not ignored.
  #[test]
  fn fields_must_fit_the_engine() {
    let strata = LaunchOptions { drafting: Some(Drafting::Dflash2), ..Default::default() };
    assert!(strata.validate(Engine::Strata).is_ok());
    assert!(
      strata
        .validate(Engine::LlamaCpp)
        .unwrap_err()
        .contains("drafting does not apply to llama.cpp")
    );
    let llama = LaunchOptions { flash_attention: Some(Switch::On), ..Default::default() };
    assert!(llama.validate(Engine::LlamaCpp).is_ok());
    assert!(llama.validate(Engine::Strata).is_err());
    assert!(
      LaunchOptions { parallel: Some(2), ..Default::default() }.validate(Engine::Omlx).is_err()
    );
  }

  /// Scenario: llama.cpp flags match the installed engine's names, and a draft model turns on
  /// draft-simple by itself.
  #[test]
  fn llama_flags() {
    let o = LaunchOptions {
      parallel: Some(4),
      kv_cache: Some(KvCache::Q8),
      flash_attention: Some(Switch::On),
      threads: Some(8),
      draft_model: Some(draft()),
      draft_max: Some(8),
      ..Default::default()
    };
    assert!(o.validate(Engine::LlamaCpp).is_ok());
    let args = o.llama_args(Some(&PathBuf::from("/m/draft.gguf")));
    let has = |f: &str, v: &str| args.windows(2).any(|w| w[0] == f && w[1] == v);
    assert!(
      has("--parallel", "4") && has("--cache-type-k", "q8_0") && has("--cache-type-v", "q8_0")
    );
    assert!(has("--flash-attn", "on") && has("--threads", "8"));
    assert!(
      has("--spec-type", "draft-simple")
        && has("--spec-draft-model", "/m/draft.gguf")
        && has("--spec-draft-n-max", "8")
    );
  }

  /// Scenario: speculative modes and the draft model must agree.
  #[test]
  fn speculative_modes_need_the_right_inputs() {
    let needs =
      LaunchOptions { speculative: Some(Speculative::DraftDflash2), ..Default::default() };
    assert!(needs.validate(Engine::LlamaCpp).unwrap_err().contains("needs a draft model"));
    let extra = LaunchOptions {
      speculative: Some(Speculative::DraftMtp),
      draft_model: Some(draft()),
      ..Default::default()
    };
    assert!(extra.validate(Engine::LlamaCpp).unwrap_err().contains("only used by"));
    // MTP and n-gram need no model at all.
    for s in [Speculative::DraftMtp, Speculative::NgramMod] {
      let o = LaunchOptions { speculative: Some(s), ..Default::default() };
      assert!(o.validate(Engine::LlamaCpp).is_ok());
      assert!(o.llama_args(None).contains(&s.flag().to_owned()));
    }
    assert!(
      LaunchOptions {
        speculative: Some(Speculative::DraftDflash2),
        draft_model: Some(draft()),
        ..Default::default()
      }
      .validate(Engine::LlamaCpp)
      .is_ok()
    );
  }

  /// Scenario: Strata flags use Strata's own vocabulary (`--kv int8`, `--drafting dflash2`).
  #[test]
  fn strata_flags() {
    let o = LaunchOptions {
      parallel: Some(1),
      kv_cache: Some(KvCache::Q8),
      drafting: Some(Drafting::Dflash2),
      mtp: Some(Switch::Off),
      effort: Some(Effort::Low),
      ..Default::default()
    };
    assert!(o.validate(Engine::Strata).is_ok());
    let args = o.strata_args();
    let has = |f: &str, v: &str| args.windows(2).any(|w| w[0] == f && w[1] == v);
    assert!(
      has("--kv", "int8")
        && has("--drafting", "dflash2")
        && has("--mtp", "off")
        && has("--effort", "low")
    );
    // `parallel` is applied where the base arguments are built, not here.
    assert!(!args.contains(&"--parallel".to_owned()));
  }
}
