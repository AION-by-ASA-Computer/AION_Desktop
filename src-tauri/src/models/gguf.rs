//! Minimal GGUF header reader.
//!
//! Role: lets the recommender size a model it does not know (a custom model added from
//! Hugging Face or imported from disk) by reading the few metadata keys that matter: name,
//! architecture, layer count, KV heads, head dimension and trained context. Without them the
//! KV-cache (and therefore the context we can serve) could only be guessed.
//!
//! Only the header is read, never the tensors. Arrays (the tokenizer vocabulary is the big one)
//! are skipped without being stored. The reader works on any [`Read`], so it parses a local
//! file directly and a remote file from the first bytes fetched with an HTTP `Range` request.
//! Format reference: the GGUF specification in the llama.cpp repository (`docs/gguf.md`).

use std::collections::HashMap;
use std::io::{self, Read};

use super::catalog::Arch;

/// What we learn from a GGUF header.
#[derive(Debug, Clone, PartialEq)]
pub struct GgufInfo {
  /// `general.name`, when present (display name suggestion).
  pub name: Option<String>,
  /// `general.architecture` (`llama`, `qwen3`, `gemma3`...).
  pub architecture: String,
  /// KV geometry; `None` when the header lacks a key needed to compute it.
  pub arch: Option<Arch>,
}

/// Values we keep while scanning; everything else is skipped.
enum Val {
  Str(String),
  Num(u64),
  /// An array of numbers (some models store per-layer head counts), kept as its maximum.
  Max(u64),
}

fn read_u32(r: &mut impl Read) -> io::Result<u32> {
  let mut b = [0u8; 4];
  r.read_exact(&mut b)?;
  Ok(u32::from_le_bytes(b))
}

fn read_u64(r: &mut impl Read) -> io::Result<u64> {
  let mut b = [0u8; 8];
  r.read_exact(&mut b)?;
  Ok(u64::from_le_bytes(b))
}

/// Reads a GGUF string (u64 length + bytes). Lengths above 16 MiB are treated as corruption:
/// a hostile or truncated file must not make us allocate gigabytes.
fn read_string(r: &mut impl Read) -> io::Result<String> {
  let len = read_u64(r)?;
  if len > 16 << 20 {
    return Err(io::Error::new(io::ErrorKind::InvalidData, "GGUF string too long"));
  }
  let mut buf = vec![0u8; len as usize];
  r.read_exact(&mut buf)?;
  Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Discards `n` bytes.
fn skip(r: &mut impl Read, n: u64) -> io::Result<()> {
  let copied = io::copy(&mut r.take(n), &mut io::sink())?;
  if copied < n {
    return Err(io::ErrorKind::UnexpectedEof.into());
  }
  Ok(())
}

/// Size in bytes of a fixed-size value type, `None` for strings/arrays.
fn fixed_size(t: u32) -> Option<u64> {
  match t {
    0 | 1 | 7 => Some(1),
    2 | 3 => Some(2),
    4..=6 => Some(4),
    10..=12 => Some(8),
    _ => None,
  }
}

/// Reads one numeric scalar of type `t` as u64 (floats are not needed and are skipped).
fn read_num(r: &mut impl Read, t: u32) -> io::Result<Option<u64>> {
  Ok(match t {
    0 | 1 | 7 => {
      let mut b = [0u8; 1];
      r.read_exact(&mut b)?;
      Some(b[0] as u64)
    }
    2 | 3 => {
      let mut b = [0u8; 2];
      r.read_exact(&mut b)?;
      Some(u16::from_le_bytes(b) as u64)
    }
    4 | 5 => Some(read_u32(r)? as u64),
    10 | 11 => Some(read_u64(r)?),
    _ => {
      skip(r, fixed_size(t).unwrap_or(0))?;
      None
    }
  })
}

/// Reads or skips a value; returns it only when `keep` is true.
fn read_value(r: &mut impl Read, t: u32, keep: bool) -> io::Result<Option<Val>> {
  match t {
    8 => {
      if keep {
        Ok(Some(Val::Str(read_string(r)?)))
      } else {
        let len = read_u64(r)?;
        skip(r, len)?;
        Ok(None)
      }
    }
    9 => {
      let elem = read_u32(r)?;
      let len = read_u64(r)?;
      if let (true, Some(sz)) = (keep, fixed_size(elem)) {
        // Numeric array kept as its maximum (per-layer KV head counts).
        let mut max = 0u64;
        for _ in 0..len {
          if let Some(v) = read_num(r, elem)? {
            max = max.max(v);
          } else {
            skip(r, sz)?;
          }
        }
        return Ok(Some(Val::Max(max)));
      }
      match fixed_size(elem) {
        Some(sz) => skip(r, sz.saturating_mul(len))?,
        None if elem == 8 => {
          for _ in 0..len {
            let l = read_u64(r)?;
            skip(r, l)?;
          }
        }
        None => {
          return Err(io::Error::new(io::ErrorKind::InvalidData, "unsupported GGUF array type"));
        }
      }
      Ok(None)
    }
    _ => {
      if keep {
        Ok(read_num(r, t)?.map(Val::Num))
      } else {
        skip(
          r,
          fixed_size(t)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "unknown GGUF type"))?,
        )?;
        Ok(None)
      }
    }
  }
}

/// True for the keys we want to keep (matched on their suffix, so any architecture works).
fn wanted(key: &str) -> bool {
  key == "general.name"
    || key == "general.architecture"
    || [
      ".block_count",
      ".context_length",
      ".embedding_length",
      ".attention.head_count",
      ".attention.head_count_kv",
      ".attention.key_length",
    ]
    .iter()
    .any(|s| key.ends_with(s))
}

/// Parses a GGUF header from `r`. Errors on a bad magic, an unsupported version or a stream
/// that ends before the metadata does (e.g. a remote prefix that was too short).
pub fn read_header(mut r: impl Read) -> io::Result<GgufInfo> {
  let mut magic = [0u8; 4];
  r.read_exact(&mut magic)?;
  if &magic != b"GGUF" {
    return Err(io::Error::new(io::ErrorKind::InvalidData, "not a GGUF file"));
  }
  let version = read_u32(&mut r)?;
  if !(2..=3).contains(&version) {
    return Err(io::Error::new(io::ErrorKind::InvalidData, "unsupported GGUF version"));
  }
  let _tensors = read_u64(&mut r)?;
  let kv_count = read_u64(&mut r)?;

  let mut vals: HashMap<String, Val> = HashMap::new();
  for _ in 0..kv_count {
    let key = read_string(&mut r)?;
    let t = read_u32(&mut r)?;
    if let Some(v) = read_value(&mut r, t, wanted(&key))? {
      vals.insert(key, v);
    }
  }

  let text = |k: &str| match vals.get(k) {
    Some(Val::Str(s)) => Some(s.clone()),
    _ => None,
  };
  let architecture = text("general.architecture").unwrap_or_else(|| "unknown".into());
  let num = |suffix: &str| -> Option<u64> {
    let key = format!("{architecture}.{suffix}");
    match vals.get(&key) {
      Some(Val::Num(n)) | Some(Val::Max(n)) => Some(*n),
      _ => None,
    }
  };

  let layers = num("block_count");
  let heads = num("attention.head_count");
  let kv_heads = num("attention.head_count_kv").or(heads);
  let head_dim =
    num("attention.key_length").or_else(|| Some(num("embedding_length")? / heads?.max(1)));
  let arch = match (layers, kv_heads, head_dim) {
    (Some(layers), Some(kv_heads), Some(head_dim)) => Some(Arch {
      layers,
      kv_heads,
      head_dim,
      max_context: num("context_length").unwrap_or(32_768),
    }),
    _ => None,
  };
  Ok(GgufInfo { name: text("general.name"), architecture, arch })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// Builds a tiny in-memory GGUF header with the given (key, value-bytes, type) entries.
  fn gguf(entries: &[(&str, u32, Vec<u8>)]) -> Vec<u8> {
    let mut out = b"GGUF".to_vec();
    out.extend(3u32.to_le_bytes());
    out.extend(0u64.to_le_bytes());
    out.extend((entries.len() as u64).to_le_bytes());
    for (k, t, v) in entries {
      out.extend((k.len() as u64).to_le_bytes());
      out.extend(k.as_bytes());
      out.extend(t.to_le_bytes());
      out.extend(v);
    }
    out
  }

  fn s(v: &str) -> Vec<u8> {
    let mut o = (v.len() as u64).to_le_bytes().to_vec();
    o.extend(v.as_bytes());
    o
  }

  fn arr_str(items: &[&str]) -> Vec<u8> {
    let mut o = 8u32.to_le_bytes().to_vec();
    o.extend((items.len() as u64).to_le_bytes());
    for i in items {
      o.extend(s(i));
    }
    o
  }

  /// A llama-style header: KV geometry is read, the tokenizer array in between is skipped and
  /// head_dim falls back to embedding_length / head_count when key_length is absent.
  #[test]
  fn reads_geometry_and_skips_tokenizer_array() {
    let bytes = gguf(&[
      ("general.architecture", 8, s("llama")),
      ("general.name", 8, s("Tiny Llama")),
      ("tokenizer.ggml.tokens", 9, arr_str(&["a", "bb", "ccc"])),
      ("llama.block_count", 4, 22u32.to_le_bytes().to_vec()),
      ("llama.context_length", 4, 8192u32.to_le_bytes().to_vec()),
      ("llama.embedding_length", 4, 4096u32.to_le_bytes().to_vec()),
      ("llama.attention.head_count", 4, 32u32.to_le_bytes().to_vec()),
      ("llama.attention.head_count_kv", 4, 8u32.to_le_bytes().to_vec()),
    ]);
    let info = read_header(&bytes[..]).unwrap();
    assert_eq!(info.name.as_deref(), Some("Tiny Llama"));
    assert_eq!(info.arch, Some(Arch { layers: 22, kv_heads: 8, head_dim: 128, max_context: 8192 }));
  }

  /// A header cut short (remote prefix too small) is an error, not a wrong answer; a file
  /// without the geometry keys gives `arch: None` so the caller uses its conservative default.
  #[test]
  fn truncated_and_incomplete_headers() {
    let bytes = gguf(&[
      ("general.architecture", 8, s("llama")),
      ("llama.block_count", 4, 22u32.to_le_bytes().to_vec()),
    ]);
    assert_eq!(read_header(&bytes[..]).unwrap().arch, None);
    assert!(read_header(&bytes[..bytes.len() - 3]).is_err());
    assert!(read_header(&b"NOPE...."[..]).is_err());
  }

  /// Per-layer KV head arrays (hybrid models) are reduced to their maximum.
  #[test]
  fn per_layer_kv_array_uses_maximum() {
    let mut a = 4u32.to_le_bytes().to_vec(); // element type u32
    a.extend(3u64.to_le_bytes());
    for v in [0u32, 8, 2] {
      a.extend(v.to_le_bytes());
    }
    let bytes = gguf(&[
      ("general.architecture", 8, s("x")),
      ("x.block_count", 4, 3u32.to_le_bytes().to_vec()),
      ("x.attention.head_count", 4, 16u32.to_le_bytes().to_vec()),
      ("x.attention.head_count_kv", 9, a),
      ("x.attention.key_length", 4, 64u32.to_le_bytes().to_vec()),
    ]);
    let arch = read_header(&bytes[..]).unwrap().arch.unwrap();
    assert_eq!((arch.kv_heads, arch.head_dim), (8, 64));
  }
}
