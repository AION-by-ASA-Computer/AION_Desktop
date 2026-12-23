//! Safety rules of the agent browser: which actions of the model run directly, which need the
//! user's confirmation, and which are refused (`docs/piano-browser-integrato.md`, activity 1.7).
//!
//! The rules live here, in the shell, on purpose: the model (and any text a web page plants in its
//! context) can only ask for actions through the bridge, and every action passes through
//! [`decide`] before it touches the page. The pi extension only shows the confirmation card the
//! shell asks for; it cannot skip it (see `bridge.rs`, confirmation tokens).
//!
//! Rules agreed with the product owner:
//! - **sensitive sites are read-only**: banks, payments, SPID/CIE identity providers, tax and social
//!   security, health records, password managers, cloud admin consoles. The agent may open and read
//!   them, never act on them ([`blocked_category`]);
//! - **confirmation** for actions that are irreversible (send, pay, confirm, accept, publish) or that
//!   create or delete something (create, add, save, register, delete, remove, unsubscribe);
//! - **no confirmation** for what only moves around or narrows what is shown: links to other pages,
//!   search, filters, sorting, menus, tabs, filling a field, ticking a box, choosing an option,
//!   playing or pausing a video;
//! - password fields are never typed into by the agent: logins go through the user (hand-off) or,
//!   later, the credential vault;
//! - the company's IT can add read-only and blocked sites, or allow only some ([`super::managed`]).
//!
//! The classification reads the element the model targets ([`ElementInfo`], gathered by
//! `tab.rs` with a fixed script) and its visible label, in Italian and English. It is a heuristic:
//! when a label is ambiguous it errs on the side of asking.
//!
//! Pure module (no browser, no I/O) so every rule is unit-tested.

use serde::Deserialize;

/// What the shell knows about the element an action targets, read from the page by `tab.rs`.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct ElementInfo {
  /// Lower-case tag name (`button`, `a`, `input`, ...).
  pub tag: String,
  /// Lower-case `type` attribute of inputs and buttons.
  pub input_type: String,
  /// ARIA `role` attribute, if any.
  pub role: String,
  /// Visible label: aria-label, text, value, title or placeholder (truncated by the page script).
  pub text: String,
  /// Resolved `href` of links.
  pub href: String,
  /// The element belongs to a `<form>`.
  pub in_form: bool,
  /// Lower-case method of that form (`get` or `post`); empty without a form.
  pub form_method: String,
  /// Activating the element submits its form (submit button or input).
  pub submits: bool,
  /// A password field (or a field the page marks as a password with `autocomplete`).
  pub password: bool,
  /// A search field: `type=search`, role searchbox, or inside a search landmark.
  pub search: bool,
  /// A multi-line text area (Enter adds a line instead of submitting).
  pub multiline: bool,
}

/// An action the model asks for (the bridge methods that act on the page).
#[derive(Debug, Clone, PartialEq)]
pub enum Action<'a> {
  Click,
  /// `submit`: Enter is pressed after typing.
  Type {
    submit: bool,
  },
  Select,
  /// A key press on the focused element.
  Press {
    key: &'a str,
  },
  Scroll,
  Wait,
  /// Start or pause a video or audio of the page.
  Media,
}

/// Outcome of [`decide`]. `Confirm` texts are for the user (shown on the card, in Italian);
/// `Refuse` texts are for the model (English, like every tool message).
#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
  Allow,
  /// Ask the user first; the text explains why (shown on the confirmation card).
  Confirm(String),
  /// Never allowed; the text is the explanation for the model.
  Refuse(String),
}

/// Sensitive categories whose sites are read-only for the agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
  Bank,
  Payments,
  DigitalIdentity,
  TaxAndSocialSecurity,
  Health,
  PasswordManager,
  AdminConsole,
}

impl Category {
  /// Name used in messages to the model and the user.
  pub fn label(self) -> &'static str {
    match self {
      Category::Bank => "bank",
      Category::Payments => "payments",
      Category::DigitalIdentity => "digital identity (SPID/CIE)",
      Category::TaxAndSocialSecurity => "tax and social security",
      Category::Health => "health records",
      Category::PasswordManager => "password manager",
      Category::AdminConsole => "administration console",
    }
  }
}

/// Domains of the read-only categories. A host matches a domain when it is the domain itself or one
/// of its subdomains. The list covers the main Italian services and the global ones users meet most;
/// it is meant to grow (and to become configurable by the company's IT, plan 1.10).
const BLOCKED_DOMAINS: &[(&str, Category)] = &[
  // Banks (online banking portals).
  ("intesasanpaolo.com", Category::Bank),
  ("unicredit.it", Category::Bank),
  ("bancobpm.it", Category::Bank),
  ("bper.it", Category::Bank),
  ("mps.it", Category::Bank),
  ("credem.it", Category::Bank),
  ("fineco.it", Category::Bank),
  ("finecobank.com", Category::Bank),
  ("ing.it", Category::Bank),
  ("bnl.it", Category::Bank),
  ("bancamediolanum.it", Category::Bank),
  ("credit-agricole.it", Category::Bank),
  ("bancodesio.it", Category::Bank),
  ("bancasella.it", Category::Bank),
  ("popso.it", Category::Bank),
  ("widiba.it", Category::Bank),
  ("chebanca.it", Category::Bank),
  ("hype.it", Category::Bank),
  ("n26.com", Category::Bank),
  ("revolut.com", Category::Bank),
  ("bancoposta.it", Category::Bank),
  ("poste.it", Category::Bank),
  ("posteitaliane.it", Category::Bank),
  // Payments.
  ("paypal.com", Category::Payments),
  ("satispay.com", Category::Payments),
  ("nexi.it", Category::Payments),
  ("pagopa.gov.it", Category::Payments),
  ("checkout.pagopa.it", Category::Payments),
  ("pay.google.com", Category::Payments),
  ("wise.com", Category::Payments),
  ("klarna.com", Category::Payments),
  ("scalapay.com", Category::Payments),
  ("dashboard.stripe.com", Category::Payments),
  // Digital identity (SPID identity providers, CIE, government login).
  ("spid.gov.it", Category::DigitalIdentity),
  ("posteid.poste.it", Category::DigitalIdentity),
  ("id.lepida.it", Category::DigitalIdentity),
  ("sielteid.it", Category::DigitalIdentity),
  ("identity.infocert.it", Category::DigitalIdentity),
  ("spid.register.it", Category::DigitalIdentity),
  ("loginspid.aruba.it", Category::DigitalIdentity),
  ("spid.namirialtsp.com", Category::DigitalIdentity),
  ("id.eht.eu", Category::DigitalIdentity),
  ("idserver.servizicie.interno.gov.it", Category::DigitalIdentity),
  ("cie.gov.it", Category::DigitalIdentity),
  ("login.agid.gov.it", Category::DigitalIdentity),
  // Tax and social security.
  ("agenziaentrate.gov.it", Category::TaxAndSocialSecurity),
  ("agenziaentrateriscossione.gov.it", Category::TaxAndSocialSecurity),
  ("inps.it", Category::TaxAndSocialSecurity),
  ("inail.it", Category::TaxAndSocialSecurity),
  ("noipa.mef.gov.it", Category::TaxAndSocialSecurity),
  // Health records.
  ("fascicolosanitario.gov.it", Category::Health),
  ("sistemats.it", Category::Health),
  ("salute.gov.it", Category::Health),
  // Password managers.
  ("1password.com", Category::PasswordManager),
  ("lastpass.com", Category::PasswordManager),
  ("bitwarden.com", Category::PasswordManager),
  ("dashlane.com", Category::PasswordManager),
  ("keepersecurity.com", Category::PasswordManager),
  ("passwords.google.com", Category::PasswordManager),
  // Cloud and identity administration consoles.
  ("portal.azure.com", Category::AdminConsole),
  ("admin.microsoft.com", Category::AdminConsole),
  ("entra.microsoft.com", Category::AdminConsole),
  ("intune.microsoft.com", Category::AdminConsole),
  ("admin.google.com", Category::AdminConsole),
  ("console.cloud.google.com", Category::AdminConsole),
  ("console.aws.amazon.com", Category::AdminConsole),
  ("signin.aws.amazon.com", Category::AdminConsole),
  ("dash.cloudflare.com", Category::AdminConsole),
];

/// Host labels that mark an online banking site whatever its domain (`homebanking.example.it`).
const BANKING_LABELS: &[&str] = &["homebanking", "home-banking", "ibanking", "onlinebanking"];

/// Category of `host` when it is a read-only site, `None` otherwise.
pub fn blocked_category(host: &str) -> Option<Category> {
  let host = host.trim_end_matches('.').to_ascii_lowercase();
  let by_domain = BLOCKED_DOMAINS.iter().find_map(|(domain, category)| {
    let matches =
      host == *domain || host.strip_suffix(domain).is_some_and(|prefix| prefix.ends_with('.'));
    matches.then_some(*category)
  });
  by_domain
    .or_else(|| host.split('.').any(|l| BANKING_LABELS.contains(&l)).then_some(Category::Bank))
}

/// Host of a URL (`https://a.b.it/x` → `a.b.it`), empty when there is none (`about:blank`).
pub fn host_of(url: &str) -> String {
  let rest = url.split_once("://").map(|(_, r)| r).unwrap_or("");
  let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
  let host = authority.rsplit('@').next().unwrap_or("");
  // Strip the port (IPv6 literals keep their brackets and colons).
  let host = if host.starts_with('[') {
    host.split(']').next().map(|h| format!("{h}]")).unwrap_or_default()
  } else {
    host.split(':').next().unwrap_or("").to_string()
  };
  host.to_ascii_lowercase()
}

/// Labels that only move around or narrow what is shown: when one is present the element is never
/// treated as dangerous ("Cancella filtri", "Ordina per prezzo", "Elimina filtro").
const NEUTRAL: &[&[&str]] = &[
  &["filtra"],
  &["filtri"],
  &["filtro"],
  &["filter"],
  &["filters"],
  &["ordina", "per"],
  &["order", "by"],
  &["sort"],
  &["sort", "by"],
  &["cerca"],
  &["ricerca"],
  &["search"],
  &["find"],
  &["trova"],
];

/// Labels of irreversible actions: sending, paying, confirming, accepting, publishing.
const IRREVERSIBLE: &[&[&str]] = &[
  &["invia"],
  &["inviare"],
  &["invio"],
  &["spedisci"],
  &["conferma"],
  &["confermare"],
  &["confermo"],
  &["paga"],
  &["pagare"],
  &["pagamento"],
  &["acquista"],
  &["acquistare"],
  &["compra"],
  &["comprare"],
  &["ordina"],
  &["prenota"],
  &["prenotare"],
  &["sottoscrivi"],
  &["firma"],
  &["firmare"],
  &["autorizza"],
  &["approva"],
  &["trasferisci"],
  &["bonifico"],
  &["pubblica"],
  &["pubblicare"],
  &["accetta"],
  &["accetto"],
  &["acconsento"],
  &["send"],
  &["submit"],
  &["confirm"],
  &["pay"],
  &["purchase"],
  &["buy"],
  &["checkout"],
  &["order"],
  &["place", "order"],
  &["book"],
  &["subscribe"],
  &["authorize"],
  &["approve"],
  &["transfer"],
  &["publish"],
  &["post"],
  &["accept"],
  &["agree"],
];

/// Labels of actions that create something.
const CREATES: &[&[&str]] = &[
  &["crea"],
  &["creare"],
  &["aggiungi"],
  &["registrati"],
  &["registrazione"],
  &["iscriviti"],
  &["salva"],
  &["salvare"],
  &["create"],
  &["add"],
  &["register"],
  &["signup"],
  &["sign", "up"],
  &["save"],
  &["upload"],
];

/// Labels of actions that delete something.
const DELETES: &[&[&str]] = &[
  &["elimina"],
  &["eliminare"],
  &["cancella"],
  &["cancellare"],
  &["rimuovi"],
  &["rimuovere"],
  &["svuota"],
  &["disiscriviti"],
  &["revoca"],
  &["disattiva"],
  &["annulla", "ordine"],
  &["annulla", "abbonamento"],
  &["annulla", "prenotazione"],
  &["delete"],
  &["remove"],
  &["unsubscribe"],
  &["revoke"],
  &["deactivate"],
  &["cancel", "order"],
  &["cancel", "subscription"],
  &["close", "account"],
  &["chiudi", "conto"],
];

/// Lower-case words of a label without accents (`"Procedi all'Acquisto"` → `procedi all acquisto`).
fn words(text: &str) -> Vec<String> {
  let folded: String = text
    .chars()
    .flat_map(char::to_lowercase)
    .map(|c| match c {
      'à' | 'á' | 'â' | 'ä' => 'a',
      'è' | 'é' | 'ê' | 'ë' => 'e',
      'ì' | 'í' | 'î' | 'ï' => 'i',
      'ò' | 'ó' | 'ô' | 'ö' => 'o',
      'ù' | 'ú' | 'û' | 'ü' => 'u',
      c if c.is_alphanumeric() => c,
      _ => ' ',
    })
    .collect();
  folded.split_whitespace().map(str::to_string).collect()
}

/// True when one of `phrases` appears in `words` as consecutive words.
fn contains_any(words: &[String], phrases: &[&[&str]]) -> bool {
  phrases.iter().any(|phrase| {
    words.windows(phrase.len()).any(|w| w.iter().zip(phrase.iter()).all(|(a, b)| a == b))
  })
}

/// Why activating an element with this label needs confirmation, if it does.
pub fn dangerous_label(text: &str) -> Option<&'static str> {
  // `tab.rs` joins two different names of one element with " / " (screen-reader name and shown
  // text). Each is judged alone: a page must not cancel "Elimina account" by naming the same
  // button "Filtra" (prompt injection), since a neutral word vetoes the label it is in.
  text.split(NAME_SEPARATOR).find_map(dangerous_name)
}

/// Separator of the two names of an element in [`ElementInfo::text`] (see `ELEMENT_INFO_JS`).
const NAME_SEPARATOR: &str = " / ";

/// [`dangerous_label`] for a single name.
fn dangerous_name(text: &str) -> Option<&'static str> {
  let words = words(text);
  if contains_any(&words, NEUTRAL) {
    return None;
  }
  if contains_any(&words, DELETES) {
    Some("elimina qualcosa")
  } else if contains_any(&words, IRREVERSIBLE) {
    Some("invia, paga, conferma o accetta qualcosa")
  } else if contains_any(&words, CREATES) {
    Some("crea o aggiunge qualcosa")
  } else {
    None
  }
}

/// True for a link that only goes to another page (real `href`, not a script or an in-page anchor
/// used as a button): following it changes page, it does not change data.
fn is_plain_link(el: &ElementInfo) -> bool {
  let link = el.tag == "a" || el.role == "link";
  let href = el.href.trim();
  link
    && el.role != "button"
    && !href.is_empty()
    && !href.starts_with("javascript:")
    && !href.ends_with('#')
}

/// Short description of an element for the confirmation card (Italian, like the app's users):
/// `«Invia ordine»` or the kind of element.
pub fn describe(el: &ElementInfo) -> String {
  let text = el.text.trim();
  if !text.is_empty() {
    return format!("«{text}»");
  }
  match (el.tag.as_str(), el.input_type.as_str()) {
    ("a", _) => "un link senza nome".into(),
    ("input", _) | ("textarea", _) => "un campo senza nome".into(),
    ("select", _) => "un elenco senza nome".into(),
    ("button", _) => "un pulsante senza nome".into(),
    _ => "un elemento senza nome".into(),
  }
}

/// What a click on `el` does to data, if anything worth a confirmation.
fn click_risk(el: &ElementInfo) -> Option<String> {
  if is_plain_link(el) {
    return None;
  }
  if let Some(why) = dangerous_label(&el.text) {
    return Some(format!("Clic su {} ({why})", describe(el)));
  }
  // A submit button with a neutral or empty label still sends a form that changes data (POST);
  // a GET form only asks for a page (search, filters).
  let neutral = el.text.split(NAME_SEPARATOR).all(|name| contains_any(&words(name), NEUTRAL));
  if el.submits && el.form_method == "post" && !neutral {
    return Some(format!("Clic su {} (invia un modulo)", describe(el)));
  }
  None
}

/// What pressing Enter in `el` (the focused element) may do, if worth a confirmation.
fn enter_risk(el: &ElementInfo) -> Option<String> {
  // On a button or link, Enter activates it like a click.
  let button_like = matches!(el.tag.as_str(), "button" | "a")
    || matches!(el.role.as_str(), "button" | "link")
    || (el.tag == "input" && matches!(el.input_type.as_str(), "submit" | "button" | "image"));
  if button_like {
    return click_risk(el);
  }
  let text_field = matches!(el.tag.as_str(), "input" | "textarea") || el.role == "textbox";
  if !text_field || el.multiline {
    return None;
  }
  // Search boxes and GET forms only show results. Any other field may send a form or a message
  // (chats and comment boxes send on Enter without a form).
  if el.search || el.form_method == "get" || contains_any(&words(&el.text), NEUTRAL) {
    return None;
  }
  Some(format!("Invio nel campo {} (può inviare il modulo o un messaggio)", describe(el)))
}

/// Message for a site the company policy blocks (never opened or read by the agent).
pub fn managed_blocked(host: &str) -> String {
  format!(
    "your organization does not allow AION to open {host}. Do not try other addresses for it: \
     tell the user they can open it themselves."
  )
}

/// Decides whether an action of the model may run on a page of `host`, under the company policy
/// in force ([`super::managed::current`]).
///
/// `target` is the element the action is about: the referenced element for click, type and select,
/// the focused element for a key press; `None` for scroll and wait.
pub fn decide(action: &Action<'_>, target: Option<&ElementInfo>, host: &str) -> Decision {
  decide_with(action, target, host, super::managed::current())
}

/// [`decide`] under an explicit company policy (tests use their own).
pub fn decide_with(
  action: &Action<'_>,
  target: Option<&ElementInfo>,
  host: &str,
  managed: &super::managed::ManagedPolicy,
) -> Decision {
  use super::managed::ManagedSite;
  // Scrolling and waiting change nothing, even on read-only sites.
  if matches!(action, Action::Scroll | Action::Wait) {
    return Decision::Allow;
  }
  match managed.site(host) {
    ManagedSite::Blocked => return Decision::Refuse(managed_blocked(host)),
    ManagedSite::ReadOnly => {
      return Decision::Refuse(format!(
        "your organization made {host} read-only for AION: it may read it but never act on it. \
         Tell the user what to do there and let them do it themselves."
      ));
    }
    ManagedSite::Open => {}
  }
  if let Some(category) = blocked_category(host) {
    return Decision::Refuse(format!(
      "{host} is a {} site: AION may read it but never act on it. Tell the user what to do there \
       and let them do it themselves.",
      category.label()
    ));
  }
  let default = ElementInfo::default();
  let el = target.unwrap_or(&default);
  let risk = match action {
    Action::Click => click_risk(el),
    Action::Type { submit } => {
      if el.password {
        return Decision::Refuse(
          "AION never types passwords: call the handoff tool with kind \"login\" so the user signs \
           in themselves; the tool returns once they are done."
            .into(),
        );
      }
      if *submit { enter_risk(el) } else { None }
    }
    Action::Select => None,
    Action::Press { key } => {
      if key.eq_ignore_ascii_case("enter") {
        enter_risk(el)
      } else {
        None
      }
    }
    // Playing a video sends and changes nothing; read-only and blocked sites are refused above.
    Action::Media => None,
    Action::Scroll | Action::Wait => None,
  };
  match risk {
    Some(why) => Decision::Confirm(why),
    None => Decision::Allow,
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn button(text: &str) -> ElementInfo {
    ElementInfo { tag: "button".into(), text: text.into(), ..Default::default() }
  }

  /// Sensitive sites are matched by domain and subdomain, never by a look-alike suffix.
  #[test]
  fn read_only_sites() {
    assert_eq!(blocked_category("www.intesasanpaolo.com"), Some(Category::Bank));
    assert_eq!(blocked_category("PayPal.com."), Some(Category::Payments));
    assert_eq!(blocked_category("www.agenziaentrate.gov.it"), Some(Category::TaxAndSocialSecurity));
    assert_eq!(blocked_category("homebanking.bancaxyz.it"), Some(Category::Bank));
    assert_eq!(blocked_category("notpaypal.com"), None, "suffix without a dot is another site");
    assert_eq!(blocked_category("paypal.com.evil.example"), None);
    assert_eq!(blocked_category("www.google.com"), None);
  }

  /// Scenario: a video starts without asking on a normal site, never on a read-only one.
  #[test]
  fn media_runs_directly_except_on_read_only_sites() {
    assert_eq!(decide(&Action::Media, None, "corsi.example.it"), Decision::Allow);
    assert!(matches!(decide(&Action::Media, None, "www.inps.it"), Decision::Refuse(_)));
  }

  #[test]
  fn hosts_from_urls() {
    assert_eq!(host_of("https://www.Shop.it:8443/cart?x=1"), "www.shop.it");
    assert_eq!(host_of("http://user:pw@intranet/x"), "intranet");
    assert_eq!(host_of("about:blank"), "");
  }

  /// Scenario: the company policy adds read-only and blocked sites on top of the built-in ones.
  #[test]
  fn company_policy_sites() {
    use super::super::managed::ManagedPolicy;
    let managed = ManagedPolicy {
      blocked: vec!["facebook.com".into()],
      read_only: vec!["sharepoint.com".into()],
      ..ManagedPolicy::default()
    };
    let click = |host| decide_with(&Action::Click, Some(&button("Filtra")), host, &managed);
    assert!(
      matches!(click("www.facebook.com"), Decision::Refuse(why) if why.contains("organization"))
    );
    assert!(
      matches!(click("aion.sharepoint.com"), Decision::Refuse(why) if why.contains("read-only"))
    );
    assert_eq!(click("www.google.com"), Decision::Allow);
    let scroll = decide_with(&Action::Scroll, None, "aion.sharepoint.com", &managed);
    assert_eq!(scroll, Decision::Allow, "scrolling changes nothing");
  }

  /// Scenario (prompt injection): a neutral screen-reader name cannot hide a dangerous shown text.
  #[test]
  fn two_names_are_judged_apart() {
    assert!(dangerous_label("Filtra / Elimina account").is_some());
    assert!(dangerous_label("Elimina account / Filtra").is_some());
    assert!(dangerous_label("Filtra / Mostra tutti").is_none());
    let post = ElementInfo {
      submits: true,
      form_method: "post".into(),
      in_form: true,
      ..button("Filtra / Avanti")
    };
    assert!(matches!(decide(&Action::Click, Some(&post), "shop.it"), Decision::Confirm(_)));
  }

  /// On read-only sites nothing acts on the page, but scrolling and waiting are fine.
  #[test]
  fn read_only_sites_refuse_actions() {
    let host = "www.unicredit.it";
    assert!(matches!(decide(&Action::Click, Some(&button("Accedi")), host), Decision::Refuse(_)));
    assert!(matches!(
      decide(&Action::Type { submit: false }, Some(&ElementInfo::default()), host),
      Decision::Refuse(_)
    ));
    assert_eq!(decide(&Action::Scroll, None, host), Decision::Allow);
    assert_eq!(decide(&Action::Wait, None, host), Decision::Allow);
  }

  /// Irreversible, creating and deleting actions ask; moving around and narrowing do not.
  #[test]
  fn which_clicks_need_confirmation() {
    let ask = |text: &str| {
      matches!(decide(&Action::Click, Some(&button(text)), "shop.it"), Decision::Confirm(_))
    };
    for text in [
      "Invia ordine",
      "Procedi al pagamento",
      "Conferma",
      "Acquista ora",
      "Accetta tutti",
      "Pubblica",
      "Elimina account",
      "Rimuovi dal carrello",
      "Aggiungi al carrello",
      "Crea nuovo progetto",
      "Salva modifiche",
      "Iscriviti",
      "Send",
      "Place order",
      "Delete",
      "Sign up",
    ] {
      assert!(ask(text), "{text} should ask");
    }
    for text in [
      "Cerca",
      "Filtra risultati",
      "Cancella filtri",
      "Ordina per prezzo",
      "Sort by date",
      "Avanti",
      "Pagina successiva",
      "Mostra altri",
      "Menu",
      "Chiudi",
      "Annulla",
      "Rifiuta tutti",
      "Accedi",
      "",
    ] {
      assert!(!ask(text), "{text} should not ask");
    }
  }

  /// Links that lead to another page never ask, whatever they say; links used as buttons do.
  #[test]
  fn links_change_page_without_asking() {
    let link = |text: &str, href: &str| ElementInfo {
      tag: "a".into(),
      text: text.into(),
      href: href.into(),
      ..Default::default()
    };
    assert_eq!(
      decide(&Action::Click, Some(&link("Crea account", "https://x.it/signup")), "x.it"),
      Decision::Allow
    );
    assert!(matches!(
      decide(&Action::Click, Some(&link("Elimina", "javascript:void(0)")), "x.it"),
      Decision::Confirm(_)
    ));
  }

  /// A POST form's submit button asks even with a bland label; a GET form (search) does not.
  #[test]
  fn form_submissions() {
    let submit = |method: &str, text: &str| ElementInfo {
      tag: "button".into(),
      text: text.into(),
      in_form: true,
      form_method: method.into(),
      submits: true,
      ..Default::default()
    };
    assert!(matches!(
      decide(&Action::Click, Some(&submit("post", "Vai")), "x.it"),
      Decision::Confirm(_)
    ));
    assert_eq!(decide(&Action::Click, Some(&submit("get", "Vai")), "x.it"), Decision::Allow);
  }

  /// Enter submits from a plain field (form or chat box) but not from a search box or text area.
  #[test]
  fn enter_key() {
    let field = |f: fn(&mut ElementInfo)| {
      let mut el = ElementInfo {
        tag: "input".into(),
        input_type: "text".into(),
        text: "Messaggio".into(),
        ..Default::default()
      };
      f(&mut el);
      el
    };
    let enter = Action::Press { key: "Enter" };
    assert!(matches!(decide(&enter, Some(&field(|_| {})), "x.it"), Decision::Confirm(_)));
    assert_eq!(decide(&enter, Some(&field(|e| e.search = true)), "x.it"), Decision::Allow);
    assert_eq!(
      decide(&enter, Some(&field(|e| e.form_method = "get".into())), "x.it"),
      Decision::Allow
    );
    assert_eq!(decide(&enter, Some(&field(|e| e.multiline = true)), "x.it"), Decision::Allow);
    assert_eq!(
      decide(&Action::Press { key: "Tab" }, Some(&field(|_| {})), "x.it"),
      Decision::Allow
    );
    // Typing alone never asks; typing and pressing Enter follows the Enter rule.
    assert_eq!(
      decide(&Action::Type { submit: false }, Some(&field(|_| {})), "x.it"),
      Decision::Allow
    );
    assert!(matches!(
      decide(&Action::Type { submit: true }, Some(&field(|_| {})), "x.it"),
      Decision::Confirm(_)
    ));
  }

  /// Password fields are refused, so the model never handles a password.
  #[test]
  fn passwords_are_refused() {
    let pw = ElementInfo {
      tag: "input".into(),
      input_type: "password".into(),
      password: true,
      ..Default::default()
    };
    assert!(matches!(
      decide(&Action::Type { submit: false }, Some(&pw), "x.it"),
      Decision::Refuse(_)
    ));
  }

  /// Choosing an option or ticking a box never asks: nothing is sent until a submit.
  #[test]
  fn form_filling_does_not_ask() {
    let select = ElementInfo { tag: "select".into(), text: "Paese".into(), ..Default::default() };
    assert_eq!(decide(&Action::Select, Some(&select), "x.it"), Decision::Allow);
    let checkbox = ElementInfo {
      tag: "input".into(),
      input_type: "checkbox".into(),
      text: "Spedizione veloce".into(),
      ..Default::default()
    };
    assert_eq!(decide(&Action::Click, Some(&checkbox), "x.it"), Decision::Allow);
  }
}
