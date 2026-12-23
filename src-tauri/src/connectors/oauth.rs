//! OAuth for the connectors: sign-in in the system browser, tokens in the keychain, renewal.
//!
//! The flow is the one of RFC 8252 for desktop apps: authorization code with PKCE and a loopback
//! address on a random port, which both Google ("Desktop app" clients) and Microsoft ("Mobile and
//! desktop applications", `http://localhost`) accept without registering the port.
//!
//! Tokens are one keychain entry per connector ([`account_key`]), tied to the client they came
//! from: when the user types another client ID or directory they no longer count, so a token is
//! never renewed with, or shown as belonging to, another app.
//!
//! Used by `connectors/mod.rs` (commands, Microsoft token) and `google_mcp.rs` (Gmail token).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{Connector, Provider, Stores};
use crate::plugins::store::now_secs;
use crate::store::{Result, StoreError};

/// How long the user has to finish in the browser (password, second factor, consent).
const SIGN_IN_WAIT: Duration = Duration::from_secs(5 * 60);

/// Timeout of a call to the token endpoint.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// A token with less than this left (seconds) is treated as expired: it could run out on the way.
const EXPIRY_MARGIN: u64 = 60;

/// Microsoft's error for "this app is a public client: do not send a secret".
const PUBLIC_CLIENT: &str = "AADSTS700025";

/// Asked for next to the Gmail permissions: they only tell which account signed in.
const GOOGLE_BASE_SCOPES: &str = "openid email";

/// Asked for next to the Microsoft Graph permissions: who signed in, and `offline_access` for the
/// token used for renewals.
const MICROSOFT_BASE_SCOPES: &str = "offline_access openid profile";

/// Bumped to stop the sign-in in progress (cancelled, or replaced by a new one).
static SIGN_IN: AtomicU64 = AtomicU64::new(0);

/// One renewal at a time: Microsoft replaces the renewal token at each use, so two at once could
/// store the older one.
static RENEWAL: Mutex<()> = Mutex::new(());

/// The company's OAuth app, as entered in the plugin's settings.
#[derive(Debug, Clone)]
pub struct Client {
  pub provider: Provider,
  pub id: String,
  /// Required by Google; for Microsoft only if the app is registered on the Web platform.
  pub secret: Option<String>,
  /// Microsoft only: directory ID or domain.
  pub tenant: Option<String>,
  /// Permissions on the service, separated by spaces: the ones of the plugin's manifest
  /// (`userConfig.scopes`) or the user's own list.
  pub scopes: String,
  /// The user changed `scopes`.
  pub custom_scopes: bool,
}

impl Client {
  /// Identity of the app, stored with its tokens. Changed permissions are part of it: tokens keep
  /// the ones they were given, so the user has to sign in again to grant the new list. For
  /// Microsoft that also holds for the defaults, which a new version of the app may change.
  fn key(&self) -> String {
    let app = format!("{}|{}", self.id, self.tenant.as_deref().unwrap_or(""));
    let with_scopes = self.custom_scopes || self.provider == Provider::Microsoft;
    if with_scopes { format!("{app}|{}", self.scopes) } else { app }
  }

  /// Everything to ask for at sign-in.
  fn all_scopes(&self) -> String {
    let base = match self.provider {
      Provider::Google => GOOGLE_BASE_SCOPES,
      Provider::Microsoft => MICROSOFT_BASE_SCOPES,
    };
    format!("{base} {}", self.scopes)
  }

  /// (authorization page, token endpoint).
  fn endpoints(&self) -> (String, String) {
    match self.provider {
      Provider::Google => (
        "https://accounts.google.com/o/oauth2/v2/auth".into(),
        "https://oauth2.googleapis.com/token".into(),
      ),
      Provider::Microsoft => {
        let tenant = self.tenant.as_deref().unwrap_or("organizations");
        let base = format!("https://login.microsoftonline.com/{tenant}/oauth2/v2.0");
        (format!("{base}/authorize"), format!("{base}/token"))
      }
    }
  }

  /// Address the browser is sent back to. The host is the one each provider exempts from
  /// registering the port: Google's `127.0.0.1`, Microsoft's `localhost`.
  fn redirect(&self, port: u16) -> String {
    match self.provider {
      Provider::Google => format!("http://127.0.0.1:{port}"),
      Provider::Microsoft => format!("http://localhost:{port}"),
    }
  }
}

/// What is stored for a connector.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
  /// [`Client::key`] of the app the tokens belong to.
  client: String,
  access_token: String,
  refresh_token: Option<String>,
  /// Unix seconds.
  expires_at: u64,
  /// Address of who signed in, for display.
  pub account: Option<String>,
}

/// Keychain entry of a connector's tokens. The `:` keeps it apart from the entries of the servers
/// pi signs in to, which are plain names.
fn account_key(c: &Connector) -> String {
  format!("connector:{}", c.plugin)
}

fn keychain(e: String) -> StoreError {
  StoreError::new("keychain", e)
}

fn save(stores: &Stores, c: &Connector, tokens: &Tokens) -> Result<()> {
  stores.oauth.set(&account_key(c), &serde_json::to_string(tokens)?).map_err(keychain)
}

/// The stored tokens, if they belong to `client`. An unreadable keychain or entry counts as "not
/// signed in": the user signs in again.
pub fn signed_in(stores: &Stores, c: &Connector, client: &Client) -> Option<Tokens> {
  let text = match stores.oauth.get(&account_key(c)) {
    Ok(text) => text?,
    Err(e) => {
      log::warn!("cannot read the sign-in of {}: {e}", c.plugin);
      return None;
    }
  };
  serde_json::from_str::<Tokens>(&text).ok().filter(|t| t.client == client.key())
}

/// Forgets the tokens of a connector.
pub fn sign_out(stores: &Stores, c: &Connector) -> Result<()> {
  stores.oauth.delete(&account_key(c)).map_err(keychain)
}

/// A token valid for at least `min_left` more seconds, renewed when needed.
///
/// `rejected` is a token the service just refused: if it is still the stored one it is renewed
/// whatever its age (another call may have done it meanwhile). When the renewal fails for lack of
/// network and the stored token still works, that one is returned.
///
/// Errors: `connector_sign_in_required` (nobody signed in, or the provider withdrew the access: the
/// tokens are then deleted), `connector_refused`, `connector_network`, `keychain`.
pub fn access_token(
  stores: &Stores,
  c: &Connector,
  client: &Client,
  min_left: u64,
  rejected: Option<&str>,
) -> Result<String> {
  let token_url = client.endpoints().1;
  access_token_at(stores, c, client, min_left, rejected, &token_url)
}

/// [`access_token`] with the token endpoint as a parameter, for the tests.
fn access_token_at(
  stores: &Stores,
  c: &Connector,
  client: &Client,
  min_left: u64,
  rejected: Option<&str>,
  token_url: &str,
) -> Result<String> {
  let sign_in = || StoreError::new("connector_sign_in_required", "nobody is signed in");
  let _one_at_a_time = RENEWAL.lock().unwrap_or_else(|e| e.into_inner());
  let old = signed_in(stores, c, client).ok_or_else(sign_in)?;
  let left = old.expires_at.saturating_sub(now_secs());
  let refused = rejected == Some(old.access_token.as_str());
  if !refused && left > min_left.max(EXPIRY_MARGIN) {
    return Ok(old.access_token);
  }
  let still_good = !refused && left > EXPIRY_MARGIN;
  let Some(refresh) = old.refresh_token.clone() else {
    return if still_good { Ok(old.access_token) } else { Err(sign_in()) };
  };
  let scopes = client.all_scopes();
  let form = [
    ("grant_type", "refresh_token"),
    ("refresh_token", refresh.as_str()),
    ("scope", scopes.as_str()),
  ];
  // Google does not take a scope here: the renewed token keeps the ones the user granted.
  let form = if client.provider == Provider::Google { &form[..2] } else { &form[..] };
  match token_request(client, token_url, form) {
    Ok(answer) => {
      let mut new = tokens_from(client, &answer)?;
      // Google does not send the renewal token again, and neither may repeat who the user is.
      new.refresh_token = new.refresh_token.or(old.refresh_token);
      new.account = new.account.or(old.account);
      save(stores, c, &new)?;
      Ok(new.access_token)
    }
    // Withdrawn, expired or changed password: only a new sign-in helps.
    Err(e) if e.code == "connector_grant_gone" => {
      sign_out(stores, c)?;
      Err(sign_in())
    }
    Err(e) if still_good => {
      log::warn!("cannot renew the access of {} yet: {}", c.plugin, e.message);
      Ok(old.access_token)
    }
    Err(e) => Err(e),
  }
}

/// Calls the token endpoint. Errors: `connector_network`, `connector_grant_gone` (the renewal token
/// or the code is no longer valid), `connector_refused` with the provider's explanation.
///
/// A Microsoft app on the desktop platform refuses a request that carries a secret, even a right one.
/// People paste one anyway, and a saved secret cannot be emptied from the form, so the request is
/// repeated without it. Microsoft checks the client before it uses the code, which stays valid; PKCE
/// still protects the exchange.
fn token_request(client: &Client, url: &str, form: &[(&str, &str)]) -> Result<Value> {
  let outcome = token_request_once(client, url, form, client.secret.as_deref());
  match outcome {
    Err(e)
      if client.provider == Provider::Microsoft
        && client.secret.is_some()
        && e.message.contains(PUBLIC_CLIENT) =>
    {
      log::info!("the Microsoft app is a desktop app: its client secret is not used");
      token_request_once(client, url, form, None)
    }
    outcome => outcome,
  }
}

/// `pairs` as an `application/x-www-form-urlencoded` body. Written with the URL type, whose query
/// has the same encoding: `RequestBuilder::form` is an optional feature from reqwest 0.13 on, and
/// one that 0.12 does not know, so it cannot be used with both.
fn form_body(pairs: &[(&str, &str)]) -> String {
  let mut url = reqwest::Url::parse("https://localhost").expect("a valid constant URL");
  url.query_pairs_mut().extend_pairs(pairs);
  url.query().unwrap_or_default().to_string()
}

/// One call to the token endpoint, with `secret` when given (see [`token_request`]).
fn token_request_once(
  client: &Client,
  url: &str,
  form: &[(&str, &str)],
  secret: Option<&str>,
) -> Result<Value> {
  let mut form: Vec<(&str, &str)> = form.to_vec();
  form.push(("client_id", &client.id));
  if let Some(secret) = secret {
    form.push(("client_secret", secret));
  }
  let network = |e: reqwest::Error| {
    // Without the URL: it is noise for the user, who reads this message.
    StoreError::new("connector_network", e.without_url().to_string())
  };
  let (ok, body) = tauri::async_runtime::block_on(async {
    let http = reqwest::Client::builder().timeout(HTTP_TIMEOUT).build()?;
    let answer = http
      .post(url)
      .header(reqwest::header::CONTENT_TYPE, "application/x-www-form-urlencoded")
      .body(form_body(&form))
      .send()
      .await?;
    let ok = answer.status().is_success();
    Ok((ok, answer.text().await?))
  })
  .map_err(network)?;
  let answer: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
  if ok && answer["access_token"].is_string() {
    return Ok(answer);
  }
  let error = answer["error"].as_str().unwrap_or("unexpected answer");
  let text = answer["error_description"].as_str().unwrap_or("");
  let code = if error == "invalid_grant" { "connector_grant_gone" } else { "connector_refused" };
  Err(StoreError::new(code, format!("{error}: {text}").trim_end_matches([':', ' ']).to_string()))
}

/// Builds the stored form of a token answer.
fn tokens_from(client: &Client, answer: &Value) -> Result<Tokens> {
  let text = |key: &str| answer[key].as_str().map(String::from);
  Ok(Tokens {
    client: client.key(),
    access_token: text("access_token")
      .ok_or_else(|| StoreError::new("connector_refused", "no token in the answer"))?,
    refresh_token: text("refresh_token"),
    // Both providers send it; an hour is the shortest lifetime they use.
    expires_at: now_secs() + answer["expires_in"].as_u64().unwrap_or(3600),
    account: text("id_token").and_then(|t| account_of(&t)),
  })
}

/// Address of the user in an ID token. The signature is not checked: the token comes straight from
/// the provider over TLS (OpenID Connect allows it) and the address is only displayed.
fn account_of(id_token: &str) -> Option<String> {
  let payload = URL_SAFE_NO_PAD.decode(id_token.split('.').nth(1)?.trim_end_matches('=')).ok()?;
  let claims: Value = serde_json::from_slice(&payload).ok()?;
  ["email", "preferred_username"].iter().find_map(|k| claims[k].as_str()).map(String::from)
}

// --- sign-in -------------------------------------------------------------------------------------

/// Stops the sign-in in progress, if any.
pub fn cancel_sign_in() {
  SIGN_IN.fetch_add(1, Ordering::SeqCst);
}

/// 256 random bits as URL-safe text, for the PKCE verifier and the `state`.
fn random() -> String {
  let mut bytes = [0u8; 32];
  getrandom::fill(&mut bytes).expect("the operating system random source failed");
  URL_SAFE_NO_PAD.encode(bytes)
}

/// Signs the user in and stores the tokens. Blocks until the user finishes in the browser, at most
/// [`SIGN_IN_WAIT`]. `open` opens a URL in the system browser; `lang` is the language of the page
/// shown at the end. A sign-in already waiting is stopped. Errors: see `connector_sign_in`.
pub fn sign_in(
  stores: &Stores,
  c: &Connector,
  client: &Client,
  lang: &str,
  open: &dyn Fn(&str) -> std::result::Result<(), String>,
) -> Result<()> {
  let epoch = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
  let internal = |e: std::io::Error| StoreError::new("internal", e.to_string());
  let listener = TcpListener::bind("127.0.0.1:0").map_err(internal)?;
  // Polled, so a cancel is noticed while waiting.
  listener.set_nonblocking(true).map_err(internal)?;
  let redirect = client.redirect(listener.local_addr().map_err(internal)?.port());
  let (verifier, state) = (random(), random());
  let (authorize, token_url) = client.endpoints();
  open(&authorize_url(client, &authorize, &redirect, &state, &verifier))
    .map_err(|e| StoreError::new("internal", format!("cannot open the browser: {e}")))?;
  let (outcome, browser) = wait_for_code(&listener, &state, epoch)?;
  // The browser waits for the exchange too, so its page never says "done" when it is not.
  let done = outcome.and_then(|code| {
    let form = [
      ("grant_type", "authorization_code"),
      ("code", code.as_str()),
      ("redirect_uri", redirect.as_str()),
      ("code_verifier", verifier.as_str()),
    ];
    let answer = token_request(client, &token_url, &form).map_err(|e| {
      // A refused code is not "sign in again later": show what the provider said.
      if e.code == "connector_grant_gone" {
        StoreError::new("connector_refused", e.message)
      } else {
        e
      }
    })?;
    check_scopes(client, &answer)?;
    save(stores, c, &tokens_from(client, &answer)?)
  });
  answer_browser(browser, "200 OK", final_text(done.is_ok(), lang));
  done
}

/// What the browser shows at the end of a sign-in.
fn final_text(ok: bool, lang: &str) -> &'static str {
  match (ok, lang.starts_with("it")) {
    (true, true) => "Accesso completato. Puoi chiudere questa scheda e tornare ad AION Desktop.",
    (true, false) => "You are signed in. You can close this tab and go back to AION Desktop.",
    (false, true) => "Accesso non riuscito. Torna ad AION Desktop per i dettagli.",
    (false, false) => "The sign-in did not work. Go back to AION Desktop for the details.",
  }
}

/// Google lets the user untick single permissions on its page. Without any Gmail permission the
/// connector is useless: better to say so now than at the first question.
fn check_scopes(client: &Client, answer: &Value) -> Result<()> {
  let granted = answer["scope"].as_str().unwrap_or("");
  if client.provider == Provider::Google && !granted.contains("/auth/gmail.") {
    return Err(StoreError::new("connector_scope_missing", "no Gmail permission was granted"));
  }
  Ok(())
}

/// The address of the provider's sign-in page for this request.
fn authorize_url(
  client: &Client,
  authorize: &str,
  redirect: &str,
  state: &str,
  verifier: &str,
) -> String {
  let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
  let mut url = reqwest::Url::parse(authorize).expect("the endpoints are valid URLs");
  let mut query = url.query_pairs_mut();
  query
    .append_pair("client_id", &client.id)
    .append_pair("response_type", "code")
    .append_pair("redirect_uri", redirect)
    .append_pair("scope", &client.all_scopes())
    .append_pair("state", state)
    .append_pair("code_challenge", &challenge)
    .append_pair("code_challenge_method", "S256");
  match client.provider {
    // Without `consent` Google sends the renewal token only the first time an account signs in.
    Provider::Google => {
      query.append_pair("access_type", "offline").append_pair("prompt", "consent")
    }
    // Lets the user choose the work account when the browser knows several.
    Provider::Microsoft => {
      query.append_pair("response_mode", "query").append_pair("prompt", "select_account")
    }
  };
  drop(query);
  url.into()
}

/// Waits for the browser to come back with the code of this request (`state`). Returns what it
/// brought and its connection, still to be answered.
fn wait_for_code(
  listener: &TcpListener,
  state: &str,
  epoch: u64,
) -> Result<(Result<String>, TcpStream)> {
  let deadline = Instant::now() + SIGN_IN_WAIT;
  loop {
    if SIGN_IN.load(Ordering::SeqCst) != epoch {
      return Err(StoreError::new("connector_cancelled", "the sign-in was cancelled"));
    }
    if Instant::now() >= deadline {
      return Err(StoreError::new("connector_timeout", "the sign-in was not completed in time"));
    }
    match listener.accept() {
      // A browser may also ask for a favicon or open a spare connection: only a request that
      // carries our `state` ends the wait.
      Ok((stream, _)) => {
        if let Some(outcome) = read_callback(&stream, state) {
          return Ok((outcome, stream));
        }
        answer_browser(stream, "404 Not Found", "");
      }
      Err(_) => std::thread::sleep(Duration::from_millis(100)),
    }
  }
}

/// Reads one request to the loopback address. `None` when it is not the end of this sign-in.
fn read_callback(stream: &TcpStream, state: &str) -> Option<Result<String>> {
  stream.set_nonblocking(false).ok()?;
  stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
  let mut line = String::new();
  BufReader::new(stream.take(16 * 1024)).read_line(&mut line).ok()?;
  parse_callback(&line, state)
}

/// Answers the browser with a small page. A browser that is gone does not matter.
fn answer_browser(mut stream: TcpStream, status: &str, text: &str) {
  let page = format!(
    "<!doctype html><meta charset=utf-8><title>AION Desktop</title><body style=\"font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem\"><p>{text}</p>"
  );
  let _ = write!(
    stream,
    "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{page}",
    page.len()
  );
  let _ = stream.flush();
}

/// The result carried by a request line (`GET /?code=…&state=… HTTP/1.1`): the code, or why the
/// provider refused. `None` when `state` is missing or another one: not an answer to this sign-in.
fn parse_callback(line: &str, state: &str) -> Option<Result<String>> {
  let target = line.strip_prefix("GET ")?.split(' ').next()?;
  let url = reqwest::Url::parse("http://127.0.0.1").ok()?.join(target).ok()?;
  let value = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
  if value("state")? != state {
    return None;
  }
  if let Some(code) = value("code") {
    return Some(Ok(code));
  }
  let error = value("error")?;
  if error == "access_denied" && value("error_description").is_none() {
    return Some(Err(StoreError::new("connector_cancelled", "the user refused the access")));
  }
  let text = value("error_description").unwrap_or_default();
  Some(Err(StoreError::new("connector_refused", format!("{error}: {text}"))))
}

#[cfg(test)]
pub(crate) mod tests {
  use super::super::{CONNECTORS, Stores};
  use super::*;
  use crate::plugins::config::tests::Fake;
  use crate::secrets::KeyStore;
  use std::path::Path;

  /// Stores tokens for `client` as a sign-in would, lasting `lasts` seconds.
  pub fn store(s: &Stores, c: &Connector, client: &Client, token: &str, lasts: u64) {
    let tokens = Tokens {
      client: client.key(),
      access_token: token.into(),
      refresh_token: Some("renew-1".into()),
      expires_at: now_secs() + lasts,
      account: Some("anna@example.com".into()),
    };
    save(s, c, &tokens).unwrap();
  }

  fn google() -> Client {
    Client {
      provider: Provider::Google,
      id: "app".into(),
      secret: Some("shh".into()),
      tenant: None,
      scopes: "https://www.googleapis.com/auth/gmail.readonly".into(),
      custom_scopes: false,
    }
  }

  fn microsoft() -> Client {
    Client {
      provider: Provider::Microsoft,
      id: "app".into(),
      secret: None,
      tenant: Some("contoso.com".into()),
      scopes: "User.Read Mail.Read".into(),
      custom_scopes: false,
    }
  }

  /// A token endpoint that answers one request with `status` and `body`. Returns its URL and a
  /// handle giving the form it received.
  fn endpoint(status: &str, body: &str) -> (String, std::thread::JoinHandle<String>) {
    let (url, forms) = endpoint_of(&[(status, body)]);
    (url, std::thread::spawn(move || forms.join().unwrap().remove(0)))
  }

  /// Like [`endpoint`], with one answer per request; the handle gives all the forms.
  fn endpoint_of(answers: &[(&str, &str)]) -> (String, std::thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/token", listener.local_addr().unwrap());
    let answers: Vec<String> = answers
      .iter()
      .map(|(status, body)| {
        format!(
          "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
          body.len()
        )
      })
      .collect();
    let handle = std::thread::spawn(move || {
      let serve = |answer: String| {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut length = 0;
        loop {
          let mut line = String::new();
          reader.read_line(&mut line).unwrap();
          if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = v.trim().parse().unwrap();
          }
          if line.trim().is_empty() {
            break;
          }
        }
        let mut form = vec![0; length];
        reader.read_exact(&mut form).unwrap();
        stream.write_all(answer.as_bytes()).unwrap();
        String::from_utf8(form).unwrap()
      };
      answers.into_iter().map(serve).collect()
    });
    (url, handle)
  }

  /// Scenario: secrets and URLs keep every character through the body of a token request.
  #[test]
  fn token_requests_are_form_encoded() {
    let body = form_body(&[("client_secret", "a+b/c=&d~é"), ("scope", "x y")]);
    assert_eq!(body, "client_secret=a%2Bb%2Fc%3D%26d%7E%C3%A9&scope=x+y");
  }

  /// Scenario: the user saved a client secret for a Microsoft desktop app, which refuses it: the
  /// same request is repeated without the secret and works.
  #[test]
  fn a_secret_refused_by_a_desktop_app_is_dropped() {
    let refusal =
      r#"{"error":"invalid_client","error_description":"AADSTS700025: Client is public"}"#;
    let (url, forms) =
      endpoint_of(&[("401 Unauthorized", refusal), ("200 OK", r#"{"access_token":"t"}"#)]);
    let mut client = microsoft();
    client.secret = Some("shh".into());
    let answer = token_request(&client, &url, &[("code", "c")]).unwrap();
    assert_eq!(answer["access_token"], "t");
    let forms = forms.join().unwrap();
    assert!(forms[0].contains("client_secret=shh") && !forms[1].contains("client_secret"));
    assert!(forms[1].contains("code=c"));
  }

  /// Scenario: the sign-in page gets PKCE, the state and what each provider needs to hand out a
  /// renewal token; the secret never travels in the address.
  #[test]
  fn authorize_urls() {
    let url = authorize_url(&google(), &google().endpoints().0, "http://127.0.0.1:5", "st", "ver");
    assert!(url.starts_with("https://accounts.google.com/") && url.contains("access_type=offline"));
    assert!(url.contains("state=st") && url.contains("code_challenge_method=S256"));
    assert!(!url.contains("ver&") && !url.contains("shh"));
    let ms = microsoft();
    let url = authorize_url(&ms, &ms.endpoints().0, &ms.redirect(5), "st", "ver");
    assert!(
      url.starts_with("https://login.microsoftonline.com/contoso.com/oauth2/v2.0/authorize?")
    );
    assert!(url.contains("offline_access") && url.contains("localhost%3A5"));
  }

  /// Scenario: only a request with our state ends the wait; a refusal carries the provider's words.
  #[test]
  fn callbacks() {
    let parse = |line: &str| parse_callback(line, "st");
    assert_eq!(parse("GET /?state=st&code=a%2Fb HTTP/1.1").unwrap().unwrap(), "a/b");
    assert!(parse("GET /favicon.ico HTTP/1.1").is_none());
    assert!(parse("GET /?state=other&code=x HTTP/1.1").is_none());
    let denied = parse("GET /?state=st&error=access_denied HTTP/1.1").unwrap().unwrap_err();
    assert_eq!(denied.code, "connector_cancelled");
    let refused =
      parse("GET /?state=st&error=invalid_client&error_description=AADSTS700016 HTTP/1.1");
    let refused = refused.unwrap().unwrap_err();
    assert_eq!(
      (refused.code.as_str(), refused.message.contains("AADSTS")),
      ("connector_refused", true)
    );
  }

  /// Scenario: a fresh token is returned as it is; one close to its end is renewed, keeping the
  /// renewal token and the address when the provider does not repeat them.
  #[test]
  fn renews_only_when_needed() {
    let (secrets, oauth) = (Fake::default(), Fake::default());
    let s = Stores { data: Path::new("."), secrets: &secrets, oauth: &oauth };
    let c = &CONNECTORS[0];
    store(&s, c, &google(), "first", 3600);
    let nowhere = "http://127.0.0.1:1/token";
    assert_eq!(access_token_at(&s, c, &google(), 60, None, nowhere).unwrap(), "first");
    let (url, form) = endpoint("200 OK", r#"{"access_token":"second","expires_in":3600}"#);
    assert_eq!(access_token_at(&s, c, &google(), 3700, None, &url).unwrap(), "second");
    let form = form.join().unwrap();
    assert!(form.contains("refresh_token=renew-1") && form.contains("client_secret=shh"));
    assert!(!form.contains("scope="));
    let now = signed_in(&s, c, &google()).unwrap();
    assert_eq!(now.refresh_token.as_deref(), Some("renew-1"));
    assert_eq!(now.account.as_deref(), Some("anna@example.com"));
  }

  /// Scenario: a token the service refused is renewed even if young, unless another call already
  /// replaced it.
  #[test]
  fn a_rejected_token_is_renewed_once() {
    let (secrets, oauth) = (Fake::default(), Fake::default());
    let s = Stores { data: Path::new("."), secrets: &secrets, oauth: &oauth };
    let c = &CONNECTORS[0];
    store(&s, c, &google(), "first", 3600);
    let (url, _form) = endpoint("200 OK", r#"{"access_token":"second","expires_in":3600}"#);
    assert_eq!(access_token_at(&s, c, &google(), 0, Some("first"), &url).unwrap(), "second");
    // The endpoint is gone: a second renewal would fail.
    assert_eq!(access_token_at(&s, c, &google(), 0, Some("first"), &url).unwrap(), "second");
  }

  /// Scenario: offline, a token that still works is used; a withdrawn access deletes the tokens and
  /// asks for a new sign-in; tokens of another app do not count.
  #[test]
  fn failures_of_a_renewal() {
    let (secrets, oauth) = (Fake::default(), Fake::default());
    let s = Stores { data: Path::new("."), secrets: &secrets, oauth: &oauth };
    let (c, ms) = (&CONNECTORS[1], microsoft());
    store(&s, c, &ms, "first", 600);
    let nowhere = "http://127.0.0.1:1/token";
    assert_eq!(access_token_at(&s, c, &ms, 1800, None, nowhere).unwrap(), "first");
    let mut other = ms.clone();
    other.tenant = Some("fabrikam.com".into());
    assert!(signed_in(&s, c, &other).is_none());
    // Neither do tokens given for another list of permissions, even if both are defaults: the
    // defaults changed in an update.
    let updated = Client { scopes: "User.Read Mail.Send".into(), ..ms.clone() };
    assert!(signed_in(&s, c, &updated).is_none());
    let wider = Client { scopes: "Mail.Send".into(), custom_scopes: true, ..ms.clone() };
    assert!(signed_in(&s, c, &wider).is_none());
    let (url, _form) = endpoint("400 Bad Request", r#"{"error":"invalid_grant"}"#);
    let err = access_token_at(&s, c, &ms, 1800, None, &url).unwrap_err();
    assert_eq!(err.code, "connector_sign_in_required");
    assert!(oauth.get(&account_key(c)).unwrap().is_none());
  }

  /// Scenario: the address shown comes from the ID token of either provider; nonsense is ignored.
  #[test]
  fn account_from_the_id_token() {
    let token = |claims: &str| format!("h.{}.s", URL_SAFE_NO_PAD.encode(claims));
    assert_eq!(account_of(&token(r#"{"email":"a@b.it"}"#)).as_deref(), Some("a@b.it"));
    assert_eq!(account_of(&token(r#"{"preferred_username":"c@d.it"}"#)).as_deref(), Some("c@d.it"));
    assert_eq!(account_of("garbage"), None);
  }

  /// Scenario: unticking the Gmail permissions on Google's page is reported at sign-in.
  #[test]
  fn missing_gmail_permission() {
    let answer = serde_json::json!({ "scope": "openid email" });
    assert_eq!(check_scopes(&google(), &answer).unwrap_err().code, "connector_scope_missing");
    assert!(check_scopes(&microsoft(), &answer).is_ok());
  }
}
