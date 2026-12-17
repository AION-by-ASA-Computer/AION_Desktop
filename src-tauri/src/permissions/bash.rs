//! Recognises the few shell commands that only read, so Auto does not ask for an `ls`.
//!
//! Role: [`analyse`] answers one question for [`super::decide`]: "is this whole command line made of
//! known read-only commands, and which paths does it touch?". It is NOT a shell parser: whatever it
//! does not fully understand (variables, substitutions, redirections, unknown commands or flags)
//! makes it return `None`, and the user is asked. Being too strict costs a question; being too lax
//! would run something nobody approved, so every list below names what is allowed, never what is not.
//!
//! Flags are listed one by one because harmless commands have harmful ones: `find -delete`,
//! `sort -o file`, `rg --pre program`, `git -c core.pager=program`.
//!
//! [`uses_network`] and [`mentions_protected`] only add a warning to the question. They read the text
//! and can be fooled, which is why nothing is ever allowed because of them.

use super::paths;

/// A longer command is asked without being analysed.
const MAX_LEN: usize = 8 * 1024;

/// One argument of a known command that names a file or folder.
#[derive(Debug, Clone, PartialEq)]
pub struct ShellPath {
  /// The argument after quote removal and `~` expansion.
  pub text: String,
  /// It holds an unquoted `*` or `?`: the shell will replace it with file names.
  pub glob: bool,
  /// The command reads the content of everything below it, not only its name.
  pub search: bool,
}

/// What [`analyse`] found in a command line it fully understood.
#[derive(Debug, Default, PartialEq)]
pub struct Known {
  pub paths: Vec<ShellPath>,
  /// `git` is involved: it obeys the repository's config, so the caller checks whose it is.
  pub git: bool,
}

// --- lexer ---------------------------------------------------------------------------------------

/// One word of a command line.
#[derive(Debug, Clone, PartialEq)]
struct Word {
  text: String,
  glob: bool,
}

/// How two simple commands are joined.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Join {
  /// `;`, `&&`, `||` or a new line.
  Next,
  /// `|`: the second command reads the output of the first.
  Pipe,
}

/// A simple command and what comes before it.
type Simple = (Join, Vec<Word>);

/// Redirections that write nowhere, accepted as they are. Longer spellings first.
const SAFE_REDIRECTS: [&str; 7] = [
  "2>/dev/null",
  "2> /dev/null",
  "1>/dev/null",
  "&>/dev/null",
  ">/dev/null",
  "> /dev/null",
  "2>&1",
];

/// Splits a command line into simple commands, or `None` at the first thing it does not understand.
fn lex(command: &str, home: &str) -> Option<Vec<Simple>> {
  let mut out: Vec<Simple> = Vec::new();
  let mut words: Vec<Word> = Vec::new();
  let mut join = Join::Next;
  let mut rest = command;
  // `None` between words; a word may be empty (`''`).
  let mut word: Option<Word> = None;
  // A quoted or escaped `*`/`?` next to an active one cannot be told apart later: give up on those.
  let mut literal_wildcard = false;

  while let Some(c) = rest.chars().next() {
    let next = rest[c.len_utf8()..].chars().next();
    if word.is_none()
      && let Some(r) = SAFE_REDIRECTS.iter().find(|r| rest.starts_with(**r))
    {
      let after = rest[r.len()..].chars().next();
      // `>/dev/nullx` is another file.
      if after.is_none_or(|a| matches!(a, ' ' | '\t' | '\n' | ';' | '|' | '&')) {
        rest = &rest[r.len()..];
        continue;
      }
      return None;
    }
    let mut used = c.len_utf8();
    match c {
      ' ' | '\t' => {
        finish_word(&mut word, &mut words, &mut literal_wildcard)?;
      }
      '\n' | ';' | '|' | '&' => {
        finish_word(&mut word, &mut words, &mut literal_wildcard)?;
        let doubled = next == Some(c);
        let separator = match c {
          '|' if doubled => Join::Next,
          '|' => Join::Pipe,
          '&' if doubled => Join::Next,
          // A single `&` starts a background job.
          '&' => return None,
          _ => Join::Next,
        };
        if doubled && matches!(c, '|' | '&') {
          used += 1;
        }
        if words.is_empty() {
          // Blank lines are fine; `;;` or a line starting with an operator is not.
          if c != '\n' {
            return None;
          }
        } else {
          out.push((join, std::mem::take(&mut words)));
          join = separator;
        }
      }
      '\'' => {
        let end = rest[1..].find('\'')?;
        let text = &rest[1..1 + end];
        literal_wildcard |= text.contains(['*', '?']);
        word.get_or_insert_with(new_word).text.push_str(text);
        used = end + 2;
      }
      '"' => {
        let (text, len) = double_quoted(&rest[1..])?;
        literal_wildcard |= text.contains(['*', '?']);
        word.get_or_insert_with(new_word).text.push_str(text);
        used = len + 2;
      }
      '\\' => {
        // An escaped character is that character; an escaped new line joins two lines.
        let escaped = next.filter(|n| !n.is_control())?;
        literal_wildcard |= matches!(escaped, '*' | '?');
        word.get_or_insert_with(new_word).text.push(escaped);
        used += escaped.len_utf8();
      }
      '*' | '?' => {
        let w = word.get_or_insert_with(new_word);
        w.text.push(c);
        w.glob = true;
      }
      '~' if word.is_none() => {
        // `~user` and `~+` name folders this module does not know.
        if !matches!(next, None | Some('/' | ' ' | '\t' | '\n' | ';' | '|')) {
          return None;
        }
        word = Some(Word { text: home.to_string(), glob: false });
      }
      // `x=~/y` is expanded too when it looks like an assignment: not worth telling apart.
      '~' if word.as_ref().is_some_and(|w| w.text.ends_with(['=', ':'])) => return None,
      // A comment could hide the end of the line from whoever reads the card.
      '#' if word.is_none() => return None,
      '$' | '`' | '(' | ')' | '<' | '>' | '{' | '}' | '[' | ']' => return None,
      c if c.is_control() => return None,
      c => word.get_or_insert_with(new_word).text.push(c),
    }
    rest = &rest[used..];
  }
  finish_word(&mut word, &mut words, &mut literal_wildcard)?;
  if !words.is_empty() {
    out.push((join, words));
  } else if join == Join::Pipe {
    // `ls |` is incomplete.
    return None;
  }
  (!out.is_empty()).then_some(out)
}

fn new_word() -> Word {
  Word { text: String::new(), glob: false }
}

/// Closes the current word, if any. `None` when it mixes literal and active wildcards.
fn finish_word(
  word: &mut Option<Word>,
  words: &mut Vec<Word>,
  literal_wildcard: &mut bool,
) -> Option<()> {
  let mixed = std::mem::take(literal_wildcard);
  if let Some(w) = word.take() {
    if w.glob && mixed {
      return None;
    }
    words.push(w);
  }
  Some(())
}

/// The text inside double quotes and its length, or `None` when it is expanded by the shell.
/// A `$` just before the closing quote, a space or `|` is an ordinary character (`grep "end$"`).
fn double_quoted(rest: &str) -> Option<(&str, usize)> {
  let end = rest.find('"')?;
  let text = &rest[..end];
  if text.contains(['`', '\\']) {
    return None;
  }
  let mut chars = text.chars().peekable();
  while let Some(c) = chars.next() {
    if c == '$' && !matches!(chars.peek(), None | Some(' ' | '|')) {
      return None;
    }
  }
  Some((text, end))
}

// --- known commands --------------------------------------------------------------------------------

/// What the arguments that are not flags mean.
#[derive(PartialEq)]
enum Args {
  /// All are paths.
  Paths,
  /// The first is a search pattern (unless a flag gave one), the others are paths.
  Pattern,
  /// The command takes none.
  None,
}

/// The allowed use of one command.
struct Spec {
  name: &'static str,
  /// One-letter flags without a value; they can be grouped (`-la`).
  short: &'static str,
  /// One-letter flags followed by a value, attached (`-n5`) or not (`-n 5`).
  short_value: &'static str,
  /// Long flags without a value. `--flag=value` is also accepted: none of them takes a path.
  long: &'static [&'static str],
  /// Long flags with a value that is never a path, as `--flag=value` or `--flag value`.
  long_value: &'static [&'static str],
  /// `-5` is accepted (`head -5`, `grep -3`).
  number: bool,
  args: Args,
  /// Most paths accepted: `uniq in out` would write its second one.
  max_paths: usize,
  /// Flags that make the command read everything below a folder; `"*"` means it always does.
  recursive: &'static str,
  /// It works on the current folder when no path is given.
  default_here: bool,
}

/// Defaults of a table row; `name` is always replaced.
const PLAIN: Spec = Spec {
  name: "",
  short: "",
  short_value: "",
  long: &[],
  long_value: &[],
  number: false,
  args: Args::Paths,
  max_paths: usize::MAX,
  recursive: "",
  default_here: false,
};

/// The read-only commands Auto knows. `find` and `git` have their own rules below.
///
/// Left out on purpose: `grep -R` and `rg -L` (they follow links out of the folder), `-f`/`--files0-from`
/// (a list of paths nobody checked), `tail -f` (never ends), `rg -z` (starts decompressors).
const SPECS: &[Spec] = &[
  Spec { name: "pwd", short: "LP", args: Args::None, ..PLAIN },
  Spec {
    name: "ls",
    short: "laAhRrtSd1FGipgosn",
    long: &["--all", "--almost-all", "--human-readable", "--recursive", "--reverse", "--color"],
    default_here: true,
    ..PLAIN
  },
  Spec { name: "cat", short: "nbsAeEtTv", long: &["--number", "--show-all"], ..PLAIN },
  Spec {
    name: "head",
    short: "qv",
    short_value: "nc",
    long: &["--quiet"],
    long_value: &["--lines", "--bytes"],
    number: true,
    ..PLAIN
  },
  Spec {
    name: "tail",
    short: "qvr",
    short_value: "nc",
    long: &["--quiet"],
    long_value: &["--lines", "--bytes"],
    number: true,
    ..PLAIN
  },
  Spec {
    name: "wc",
    short: "lwcmL",
    long: &["--lines", "--words", "--bytes", "--chars", "--max-line-length"],
    ..PLAIN
  },
  Spec {
    name: "grep",
    short: "rniIlLcvwxEFGPohHsqaZ",
    short_value: "eABCm",
    long: &[
      "--recursive",
      "--line-number",
      "--ignore-case",
      "--files-with-matches",
      "--files-without-match",
      "--count",
      "--invert-match",
      "--word-regexp",
      "--line-regexp",
      "--extended-regexp",
      "--fixed-strings",
      "--perl-regexp",
      "--only-matching",
      "--no-filename",
      "--with-filename",
      "--no-messages",
      "--quiet",
      "--text",
      "--color",
      "--colour",
    ],
    long_value: &[
      "--regexp",
      "--include",
      "--exclude",
      "--exclude-dir",
      "--after-context",
      "--before-context",
      "--context",
      "--max-count",
    ],
    number: true,
    args: Args::Pattern,
    recursive: "r",
    ..PLAIN
  },
  Spec {
    name: "rg",
    short: "nNilcvwxFPoHIsSUau",
    short_value: "eABCmgtTMj",
    long: &[
      "--files",
      "--hidden",
      "--no-ignore",
      "--no-heading",
      "--heading",
      "--line-number",
      "--no-line-number",
      "--ignore-case",
      "--smart-case",
      "--case-sensitive",
      "--files-with-matches",
      "--files-without-match",
      "--count",
      "--count-matches",
      "--invert-match",
      "--word-regexp",
      "--fixed-strings",
      "--only-matching",
      "--multiline",
      "--no-filename",
      "--with-filename",
      "--vimgrep",
      "--json",
      "--stats",
      "--trim",
      "--pcre2",
      "--no-messages",
    ],
    long_value: &[
      "--regexp",
      "--glob",
      "--iglob",
      "--type",
      "--type-not",
      "--after-context",
      "--before-context",
      "--context",
      "--max-count",
      "--max-depth",
      "--max-columns",
      "--color",
      "--sort",
    ],
    args: Args::Pattern,
    recursive: "*",
    default_here: true,
    ..PLAIN
  },
  Spec {
    name: "sort",
    short: "nrufhVbgMsdiczm",
    short_value: "kt",
    long: &["--numeric-sort", "--reverse", "--unique", "--human-numeric-sort", "--version-sort"],
    long_value: &["--key", "--field-separator"],
    ..PLAIN
  },
  Spec {
    name: "uniq",
    short: "cduiz",
    short_value: "fsw",
    long: &["--count", "--repeated", "--unique", "--ignore-case"],
    max_paths: 1,
    ..PLAIN
  },
  Spec {
    name: "diff",
    short: "uqrNwbBiyaps",
    short_value: "U",
    long: &[
      "--brief",
      "--unified",
      "--recursive",
      "--new-file",
      "--ignore-all-space",
      "--ignore-space-change",
      "--ignore-blank-lines",
      "--side-by-side",
      "--color",
    ],
    // Two folders are compared file by file even without `-r`.
    recursive: "*",
    ..PLAIN
  },
  Spec { name: "stat", short: "xLlrs", short_value: "fct", long_value: &["--format"], ..PLAIN },
  Spec {
    name: "file",
    short: "biIhL",
    long: &["--brief", "--mime", "--mime-type", "--mime-encoding"],
    ..PLAIN
  },
  Spec {
    name: "du",
    short: "shkmacx",
    short_value: "d",
    long: &["--summarize", "--human-readable", "--all", "--total", "--apparent-size"],
    long_value: &["--max-depth"],
    default_here: true,
    ..PLAIN
  },
];

/// Flags whose value is a pattern: written by the model for matching, never opened as a file.
const TEXT_FLAGS: [&str; 12] = [
  "-e",
  "-g",
  "--regexp",
  "--glob",
  "--iglob",
  "--include",
  "--exclude",
  "--exclude-dir",
  "-name",
  "-iname",
  "-path",
  "-ipath",
];

/// Collects the paths of one command.
struct Collector<'a> {
  known: &'a mut Known,
  search: bool,
}

impl Collector<'_> {
  /// Adds an argument that names (or could name) a path. `-` alone is the standard input.
  fn add(&mut self, word: &Word) {
    if word.text != "-" {
      self.known.paths.push(ShellPath {
        text: word.text.clone(),
        glob: word.glob,
        search: self.search,
      });
    }
  }

  /// Adds the value of a flag given as its own argument (`-n 5`). It is checked like a path even when
  /// it should be a number: the same letter may take no value on another system (GNU and BSD
  /// differ), and the argument would then be a file.
  fn add_value(&mut self, flag: &str, value: &Word) -> Option<()> {
    if TEXT_FLAGS.contains(&flag) {
      // An unquoted wildcard here may turn into several arguments: not what was checked.
      return (!value.glob).then_some(());
    }
    self.add(value);
    Some(())
  }
}

/// Checks one simple command against its table row. `None` means "not known".
fn check_spec(spec: &Spec, args: &[Word], piped: bool, known: &mut Known) -> Option<()> {
  // Recursive flags are looked up first: they decide how the paths before them are read too.
  let short_groups = || args.iter().map(|a| a.text.as_str()).filter(|t| !t.starts_with("--"));
  let search = spec.recursive == "*"
    || (!spec.recursive.is_empty()
      && (args.iter().any(|a| a.text == "--recursive")
        || short_groups().any(|t| t.starts_with('-') && t.contains(spec.recursive))));
  let mut to = Collector { known, search };
  let mut pattern_given = false;
  let mut positional: Vec<&Word> = Vec::new();
  let mut only_paths = false;
  let mut it = args.iter();
  while let Some(arg) = it.next() {
    let text = arg.text.as_str();
    if only_paths || text == "-" || !text.starts_with('-') {
      positional.push(arg);
    } else if text == "--" {
      only_paths = true;
    } else if text.starts_with("--") {
      let (name, value) = match text.split_once('=') {
        Some((n, v)) => (n, Some(v)),
        None => (text, None),
      };
      pattern_given |= matches!(name, "--regexp" | "--files");
      if spec.long_value.contains(&name) {
        if value.is_none() {
          to.add_value(name, it.next()?)?;
        } else if arg.glob && !TEXT_FLAGS.contains(&name) {
          return None;
        }
      } else if !spec.long.contains(&name) || arg.glob {
        return None;
      }
    } else if arg.glob {
      return None;
    } else if !(spec.number && text[1..].bytes().all(|b| b.is_ascii_digit())) {
      // A group of one-letter flags; one that takes a value ends the group.
      for (at, flag) in text.char_indices().skip(1) {
        if spec.short.contains(flag) {
          continue;
        }
        if !spec.short_value.contains(flag) {
          return None;
        }
        pattern_given |= flag == 'e';
        if at + flag.len_utf8() == text.len() {
          to.add_value(&format!("-{flag}"), it.next()?)?;
        }
        break;
      }
    }
  }
  match spec.args {
    Args::None => positional.is_empty().then_some(())?,
    Args::Pattern if !pattern_given => {
      // An unquoted wildcard in the pattern would become file names.
      if positional.is_empty() || positional[0].glob {
        return None;
      }
      positional.remove(0);
    }
    _ => {}
  }
  if positional.len() > spec.max_paths || (spec.max_paths == 1 && positional.iter().any(|w| w.glob))
  {
    return None;
  }
  // `grep -r x` reads the current folder; `ls | rg x` reads the pipe instead.
  if positional.is_empty() && (spec.default_here || search) && !piped {
    to.add(&Word { text: ".".into(), glob: false });
  }
  positional.into_iter().for_each(|w| to.add(w));
  Some(())
}

/// `find`: paths, then tests that only look. Actions (`-exec`, `-delete`, `-fprint`...) are unknown.
fn check_find(args: &[Word], known: &mut Known) -> Option<()> {
  const ALONE: [&str; 11] =
    ["-print", "-print0", "-empty", "-not", "-o", "-or", "-a", "-and", "!", "(", ")"];
  const VALUE: [&str; 12] = [
    "-name",
    "-iname",
    "-path",
    "-ipath",
    "-type",
    "-maxdepth",
    "-mindepth",
    "-size",
    "-mtime",
    "-mmin",
    "-newer",
    "-perm",
  ];
  let mut to = Collector { known, search: false };
  let is_test = |w: &&Word| w.text.starts_with('-') || matches!(w.text.as_str(), "!" | "(");
  let split = args.iter().position(|w| is_test(&w)).unwrap_or(args.len());
  let (places, tests) = args.split_at(split);
  if places.is_empty() {
    to.add(&Word { text: ".".into(), glob: false });
  }
  places.iter().for_each(|w| to.add(w));
  let mut it = tests.iter();
  while let Some(test) = it.next() {
    let name = test.text.as_str();
    if test.glob {
      return None;
    }
    if VALUE.contains(&name) {
      to.add_value(name, it.next()?)?;
    } else if !ALONE.contains(&name) {
      return None;
    }
  }
  Some(())
}

/// `git status|log|diff|show` with flags that only change what is printed.
///
/// Every other argument is checked as a path, revisions included: `git diff /a /b` compares any two
/// files, also outside a repository. A revision resolves to a harmless name in the workspace.
fn check_git(args: &[Word], known: &mut Known) -> Option<()> {
  const SHORT: &str = "sbpuwqzvMC";
  const LONG: &[&str] = &[
    "--short",
    "--branch",
    "--porcelain",
    "--oneline",
    "--stat",
    "--shortstat",
    "--numstat",
    "--name-only",
    "--name-status",
    "--graph",
    "--decorate",
    "--all",
    "--cached",
    "--staged",
    "--patch",
    "--no-patch",
    "--ignore-all-space",
    "--color",
    "--no-color",
    "--reverse",
    "--merges",
    "--no-merges",
    "--first-parent",
    "--abbrev-commit",
    "--follow",
    "--summary",
    "--raw",
    "--long",
    "--ignored",
    "--no-ext-diff",
    "--no-textconv",
    "--date-order",
    "--topo-order",
    "--quiet",
    "--check",
    "--full-index",
    "--word-diff",
    "--compact-summary",
    "--no-renames",
    "--untracked-files",
    "--format",
    "--pretty",
    "--date",
    "--abbrev",
    "--unified",
    "--diff-filter",
    "--max-count",
    "--since",
    "--until",
    "--after",
    "--before",
    "--author",
    "--grep",
  ];
  known.git = true;
  let args = match args {
    [first, rest @ ..] if first.text == "--no-pager" => rest,
    all => all,
  };
  let (sub, args) = args.split_first()?;
  if !matches!(sub.text.as_str(), "status" | "log" | "diff" | "show") || sub.glob {
    return None;
  }
  // `git diff dir1 dir2` outside a repository prints the content of everything below them.
  let mut to = Collector { known, search: true };
  let mut only_paths = false;
  for arg in args {
    let text = arg.text.as_str();
    if only_paths || !text.starts_with('-') {
      to.add(arg);
      // `HEAD:.env` prints that file as it was in a commit.
      if let Some((_, file)) = text.rsplit_once(':').filter(|(_, f)| !f.is_empty()) {
        to.add(&Word { text: file.to_string(), glob: arg.glob });
      }
    } else if arg.glob {
      return None;
    } else if text == "--" {
      only_paths = true;
    } else if text.starts_with("--") {
      // Only `--flag=value`: a value given as the next argument is checked as a path above.
      LONG.contains(&text.split('=').next().unwrap_or_default()).then_some(())?;
    } else {
      let body = &text[1..];
      let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
      // `-5`, `-n5`, `-U3`, `-n 5` (the number is then harmless as a path) and `-Stext`.
      let counted = number(body)
        || body == "n"
        || body.strip_prefix(['n', 'U']).is_some_and(number)
        || body.starts_with(['S', 'G']);
      if !counted && !body.chars().all(|c| SHORT.contains(c)) {
        return None;
      }
    }
  }
  Some(())
}

/// Understands `command` completely as read-only commands, or returns `None`.
///
/// `home` replaces an unquoted `~`. The paths are returned as the commands will receive them; whether
/// they may be read is decided by the caller.
pub fn analyse(command: &str, home: &str) -> Option<Known> {
  if command.len() > MAX_LEN {
    return None;
  }
  let mut known = Known::default();
  for (join, words) in lex(command, home)? {
    let (name, args) = words.split_first()?;
    if name.glob {
      return None;
    }
    match name.text.as_str() {
      "find" => check_find(args, &mut known)?,
      "git" => check_git(args, &mut known)?,
      other => {
        let spec = SPECS.iter().find(|s| s.name == other)?;
        check_spec(spec, args, join == Join::Pipe, &mut known)?;
      }
    }
  }
  Some(known)
}

// --- warnings --------------------------------------------------------------------------------------

/// Commands that talk to other computers whatever their arguments.
const NETWORK_COMMANDS: [&str; 33] = [
  "curl",
  "wget",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "ftp",
  "telnet",
  "nc",
  "ncat",
  "ping",
  "dig",
  "nslookup",
  "host",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "bunx",
  "pip",
  "pip3",
  "uv",
  "uvx",
  "brew",
  "apt",
  "apt-get",
  "dnf",
  "winget",
  "choco",
  "docker",
  "gh",
  "Invoke-WebRequest",
];
/// Sub-commands of `git` that contact a server.
const NETWORK_GIT: [&str; 6] = ["push", "pull", "fetch", "clone", "ls-remote", "submodule"];

/// True when the text looks like it uses the network. Only for the label on the card.
pub fn uses_network(command: &str) -> bool {
  if command.contains("http://") || command.contains("https://") {
    return true;
  }
  let is_name = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '.');
  let words: Vec<&str> = command.split(|c| !is_name(c)).filter(|w| !w.is_empty()).collect();
  words.iter().any(|w| NETWORK_COMMANDS.contains(w))
    || (words.contains(&"git") && words.iter().any(|w| NETWORK_GIT.contains(w)))
}

/// The protected place a command seems to mention, so the card can warn about it and not offer to
/// remember the answer. For commands [`analyse`] does not understand.
pub fn mentions_protected(command: &str) -> Option<paths::Risk> {
  const MARKS: [(&str, paths::Risk); 6] = [
    (".ssh", paths::Risk::Secrets),
    (".aws", paths::Risk::Secrets),
    (".gnupg", paths::Risk::Secrets),
    ("Keychains", paths::Risk::Secrets),
    (".env", paths::Risk::EnvFile),
    (".git/", paths::Risk::GitInternals),
  ];
  MARKS.iter().find_map(|(mark, risk)| {
    command
      .match_indices(mark)
      .any(|(at, _)| {
        // `process.env.X` and `.environment` are other words.
        let before = command[..at].chars().next_back();
        let after = command[at + mark.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric)
          && (mark.ends_with('/') || !after.is_some_and(|c| c.is_alphanumeric() || c == '_'))
      })
      .then_some(*risk)
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  /// The paths of a command that must be known, as text.
  fn paths_of(command: &str) -> Vec<String> {
    let known = analyse(command, "/home/me").unwrap_or_else(|| panic!("not known: {command}"));
    known.paths.into_iter().map(|p| p.text).collect()
  }

  /// Scenario: the everyday read-only commands are recognised, with every path they touch.
  #[test]
  fn known_commands_and_their_paths() {
    let table: &[(&str, &[&str])] = &[
      ("pwd", &[]),
      ("ls", &["."]),
      ("ls -la src docs", &["src", "docs"]),
      ("cat 'a b.txt' c\\ d.txt \"e\"", &["a b.txt", "c d.txt", "e"]),
      ("cat ~/notes.txt", &["/home/me/notes.txt"]),
      ("head -n5 a", &["a"]),
      ("head -20 a", &["a"]),
      ("head -n 5 a", &["5", "a"]),
      ("wc -l a | sort -rn", &["a"]),
      ("grep -rn \"TODO$\" src --include=*.ts", &["src"]),
      ("grep -rn foo", &["."]),
      ("grep -e /api a", &["a"]),
      ("grep -A 3 '/api/v1' a", &["3", "a"]),
      ("ls | grep foo", &["."]),
      ("ls | rg foo", &["."]),
      ("rg -n foo src", &["src"]),
      ("rg --files", &["."]),
      ("find . -name '*.rs' -not -path './target/*'", &["."]),
      ("find src \\( -name a -o -name b \\) -type f", &["src", "f"]),
      ("find -maxdepth 2", &[".", "2"]),
      ("diff -u a b", &["a", "b"]),
      ("du -sh * 2>/dev/null", &["*"]),
      ("ls a && cat b; pwd\nstat c || file d", &["a", "b", "c", "d"]),
      ("ls missing 2>&1 | head -3", &["missing"]),
      ("cat a - ", &["a"]),
      ("cat -- -x", &["-x"]),
      ("git status", &[]),
      ("git --no-pager log --oneline -5", &[]),
      ("git log -n 5 --author=x -- src", &["5", "src"]),
      ("git diff HEAD~1 -- a.txt", &["HEAD~1", "a.txt"]),
      ("git show HEAD:.env", &["HEAD:.env", ".env"]),
      ("git diff /etc/passwd x", &["/etc/passwd", "x"]),
      ("uniq -c a", &["a"]),
    ];
    for (command, paths) in table {
      assert_eq!(paths_of(command), *paths, "{command}");
    }
  }

  /// Scenario: content searches are marked, so the caller can look for protected files below them;
  /// commands that print only names are not.
  #[test]
  fn recursive_reads_are_marked() {
    let search = |c: &str| analyse(c, "/h").unwrap().paths.iter().any(|p| p.search);
    for c in ["grep -rn x", "grep x src -r", "grep --recursive x .", "rg x", "diff -ru a b"] {
      assert!(search(c), "{c}");
    }
    for c in ["grep x a", "find . -name x", "ls -R", "du -sh .", "cat a"] {
      assert!(!search(c), "{c}");
    }
  }

  /// Scenario: every way to do more than reading, or to hide what is read, is not known.
  #[test]
  fn anything_else_is_unknown() {
    for command in [
      "",
      "   ",
      "rm x",
      "ls; rm x",
      "ls && rm x",
      "ls || rm x",
      "ls\nrm x",
      "ls | sh",
      "ls & rm x",
      "ls |",
      "; ls",
      "cat $(which ls)",
      "cat `which ls`",
      "cat \"$(id)\"",
      "cat \"$HOME/x\"",
      "cat $HOME/x",
      "cat ${HOME}",
      "cat $'\\x2e'",
      "cat <(id)",
      "cat < a",
      "cat <<EOF\nx\nEOF",
      "cat a > b",
      "cat a >> b",
      "cat a >b",
      "cat a 2>err",
      "cat a >/dev/nullx",
      "cat a >&2",
      "(ls)",
      "{ ls; }",
      "cat {a,b}",
      "cat [ab]",
      "cat ~root/x",
      "cat ~+/x",
      "cat a=~/x",
      "X=1 ls",
      "PATH=. ls",
      "/bin/ls",
      "./ls",
      "l*",
      "ls # comment",
      "cat 'unfinished",
      "cat \"unfinished",
      "ls \\",
      "ls \\\nx",
      "cat a\rb",
      "cd src",
      "env",
      "echo x",
      "xargs cat",
      "sudo ls",
      "! ls",
      "find . -delete",
      r"find . -exec rm {} \;",
      r"find . -exec rm x \;",
      "find . -execdir rm x +",
      "find . -ok rm x",
      "find . -fprint out",
      "find . -fls out",
      "find -L .",
      "find . -name *.ts",
      "sort -o out a",
      "sort -oout a",
      "sort -no out a",
      "sort --output=out a",
      "sort --outp=out a",
      "sort --compress-program=sh a",
      "sort -T /x a",
      "sort --files0-from=l",
      "uniq a b",
      "uniq *",
      "rg --pre sh x",
      "rg --pre=sh x",
      "rg -f pats x",
      "rg -L x",
      "rg -z x",
      "rg --hostname-bin=x y",
      "grep -f pats a",
      "grep -R x .",
      "grep * a",
      "grep",
      "tail -f log",
      "tail --follow log",
      "wc --files0-from=l",
      "file -f list",
      "file -C -m x",
      "diff --to-file=a b",
      "git",
      "git push",
      "git -c core.pager=sh log",
      "git -C /x log",
      "git --git-dir=x log",
      "git --exec-path=x log",
      "git log --output=x",
      "git diff --no-index a b",
      "git diff --ext-diff",
      "git show --textconv",
      "git status $(id)",
      "git config -l",
      "git diff -O x",
    ] {
      assert_eq!(analyse(command, "/h"), None, "{command:?}");
    }
    assert_eq!(analyse(&format!("cat {}", "a".repeat(MAX_LEN)), "/h"), None);
  }

  /// Scenario: wildcards are reported for the caller to expand, except where they would become
  /// something else than a path.
  #[test]
  fn wildcards() {
    let known = analyse("cat *.md 'x*'", "/h").unwrap();
    assert_eq!(known.paths.iter().map(|p| p.glob).collect::<Vec<_>>(), [true, false]);
    assert_eq!(analyse("cat 'a*'*", "/h"), None);
    assert_eq!(analyse("cat \\**", "/h"), None);
    assert!(analyse("git status", "/h").unwrap().git);
  }

  /// Scenario: the network label appears for the usual tools and not for local commands.
  #[test]
  fn network_label() {
    for c in
      ["curl x", "cd a && npm install", "git push origin main", "python -c 'get(\"https://x\")'"]
    {
      assert!(uses_network(c), "{c}");
    }
    for c in ["ls", "git commit -m x", "make", "cat curly.txt"] {
      assert!(!uses_network(c), "{c}");
    }
  }

  /// Scenario: commands naming a protected place are flagged; look-alikes are not.
  #[test]
  fn protected_mentions() {
    assert_eq!(mentions_protected("cp ~/.ssh/id x"), Some(paths::Risk::Secrets));
    assert_eq!(mentions_protected("source .env"), Some(paths::Risk::EnvFile));
    assert_eq!(mentions_protected("chmod +x .git/hooks/a"), Some(paths::Risk::GitInternals));
    for c in ["node -e 'process.env.X'", "cat .environment", "rm .gitignore"] {
      assert_eq!(mentions_protected(c), None, "{c}");
    }
  }
}
