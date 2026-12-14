//! Authentication chain, in electerm's order: private key (+certificate),
//! password, agent, default identities, keyboard-interactive, then ask the
//! user for a password.

use std::sync::Arc;

use russh::client::{Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{Certificate, PrivateKey, PrivateKeyWithHashAlg, decode_secret_key};

use super::{Client, HopOptions, SshOptions, whoami};
use crate::session::{Prompt, PromptItem, Prompter};
use crate::{Error, Result};

/// File content, or the file at `path` when content is empty.
fn content_or_file(content: &str, path: &str) -> Result<String> {
    if !content.trim().is_empty() || path.trim().is_empty() {
        return Ok(content.to_string());
    }
    let p = path.trim();
    let p = match p.strip_prefix("~/") {
        Some(rest) => dirs::home_dir().unwrap_or_default().join(rest),
        None => p.into(),
    };
    Ok(std::fs::read_to_string(p)?)
}

pub(super) async fn authenticate(h: &mut Handle<Client>, hop: &HopOptions, o: &SshOptions, ask: Option<&Prompter>) -> Result<()> {
    let user = if hop.username.is_empty() { whoami() } else { hop.username.clone() };
    let rsa_hash = h.best_supported_rsa_hash().await?.flatten();

    let key = content_or_file(&hop.private_key, &hop.private_key_path)?;
    if !key.trim().is_empty() {
        let pass = Some(hop.passphrase.as_str()).filter(|p| !p.is_empty());
        let key = Arc::new(decode_secret_key(&key, pass)?);
        let cert = content_or_file(&hop.certificate, &hop.certificate_path)?;
        if !cert.trim().is_empty() {
            let cert = Certificate::from_openssh(cert.trim()).map_err(|e| Error::msg(format!("bad certificate: {e}")))?;
            if h.authenticate_openssh_cert(&user, PrivateKeyWithHashAlg::new(key.clone(), rsa_hash), cert).await?.success() {
                return Ok(());
            }
        }
        if h.authenticate_publickey(&user, PrivateKeyWithHashAlg::new(key, rsa_hash)).await?.success() {
            return Ok(());
        }
    }
    if !hop.password.is_empty() && h.authenticate_password(&user, &hop.password).await?.success() {
        return Ok(());
    }
    if o.use_ssh_agent && try_agent(h, &user, rsa_hash, o).await {
        return Ok(());
    }
    // Default identities, like `ssh` does. Encrypted ones are skipped.
    for name in ["id_ed25519", "id_ecdsa", "id_rsa"] {
        let path = dirs::home_dir().unwrap_or_default().join(".ssh").join(name);
        if let Ok(key) = russh::keys::load_secret_key(&path, None) {
            let key: Arc<PrivateKey> = Arc::new(key);
            if h.authenticate_publickey(&user, PrivateKeyWithHashAlg::new(key, rsa_hash)).await?.success() {
                return Ok(());
            }
        }
    }
    if !o.ignore_keyboard_interactive && keyboard_interactive(h, &user, &hop.password, o, ask).await? {
        return Ok(());
    }
    // Nothing worked: ask for a password, like electerm.
    if let Some(ask) = ask {
        for _ in 0..3 {
            let p = Prompt {
                name: format!("password for {user}@{}", hop.host),
                instructions: vec![String::new()],
                prompts: vec![PromptItem { prompt: "password".into(), echo: false }],
                ..Default::default()
            };
            let Some(pw) = ask(p).await.into_iter().next() else {
                return Err(Error::msg("User cancel"));
            };
            if h.authenticate_password(&user, &pw).await?.success() {
                return Ok(());
            }
        }
    }
    Err(Error::msg(format!("authentication failed for {user}@{}", hop.host)))
}

/// Password-looking prompts get the saved password (once); `values` (one
/// answer per line) answer the rest; anything else goes to the user.
async fn keyboard_interactive(h: &mut Handle<Client>, user: &str, password: &str, o: &SshOptions, ask: Option<&Prompter>) -> Result<bool> {
    let values = o.interactive_values.as_str();
    if password.is_empty() && values.is_empty() && ask.is_none() {
        return Ok(false);
    }
    let mut password = Some(password).filter(|p| !p.is_empty());
    let mut values = Some(values).filter(|v| !v.is_empty());
    let mut r = h.authenticate_keyboard_interactive_start(user, None).await?;
    for _ in 0..8 {
        match r {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest { name, instructions, prompts } => {
                let labels: Vec<&str> = prompts.iter().map(|p| p.prompt.as_str()).collect();
                let is_pw = prompts.len() == 1 && !prompts[0].echo && password_prompt(&labels, &name, &instructions, &o.keyword_2fa);
                let answers = if prompts.is_empty() {
                    vec![]
                } else if let Some(pw) = password.filter(|_| is_pw || (ask.is_none() && values.is_none())) {
                    if is_pw {
                        password = None;
                    }
                    prompts.iter().map(|_| pw.to_string()).collect()
                } else if let Some(v) = values.take() {
                    v.lines().map(str::to_string).collect()
                } else if let Some(ask) = ask {
                    let hint = if instructions.is_empty() { name.clone() } else { instructions.clone() };
                    let p = Prompt {
                        name: if name.is_empty() { "keyboard-interactive".into() } else { name },
                        instructions: vec![instructions],
                        prompts: prompts
                            .into_iter()
                            .map(|p| PromptItem { prompt: if p.prompt.is_empty() { hint.clone() } else { p.prompt }, echo: p.echo })
                            .collect(),
                        ..Default::default()
                    };
                    let a = ask(p).await;
                    if a.is_empty() {
                        return Err(Error::msg("User cancel"));
                    }
                    a
                } else {
                    return Ok(false);
                };
                r = h.authenticate_keyboard_interactive_respond(answers).await?;
            }
        }
    }
    Ok(false)
}

const DEFAULT_2FA: &[&str] =
    &["verification code", "otp", "one-time", "two-factor", "2fa", "totp", "authenticator", "duo", "yubikey", "security code", "mfa", "passcode"];

/// electerm's `passwordPrompt`: a lone hidden prompt asking for a password,
/// or an unlabeled one whose name/instructions don't look like 2FA.
fn password_prompt(labels: &[&str], name: &str, instructions: &str, keyword_2fa: &str) -> bool {
    let label = labels[0].trim().to_lowercase();
    if !label.is_empty() {
        return label.contains("password");
    }
    let words: Vec<String> = keyword_2fa.split([',', '\n']).map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect();
    let words: Vec<&str> = if words.is_empty() { DEFAULT_2FA.to_vec() } else { words.iter().map(String::as_str).collect() };
    let hint = format!("{name}\n{instructions}").to_lowercase();
    !words.iter().any(|w| hint.contains(w))
}

/// The agent socket to use, if any.
pub(super) fn agent_path(o: &SshOptions) -> Option<String> {
    Some(o.ssh_agent.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("SSH_AUTH_SOCK").ok())
        .or_else(|| cfg!(windows).then(|| r"\\.\pipe\openssh-ssh-agent".to_string()))
}

#[cfg(unix)]
async fn try_agent(h: &mut Handle<Client>, user: &str, rsa_hash: Option<russh::keys::HashAlg>, o: &SshOptions) -> bool {
    let Some(path) = agent_path(o) else { return false };
    let Ok(stream) = tokio::net::UnixStream::connect(&path).await else { return false };
    let mut agent = russh::keys::agent::client::AgentClient::connect(stream);
    let Ok(ids) = agent.request_identities().await else { return false };
    let want = o.agent_identity.trim();
    for id in ids {
        let key = id.public_key().into_owned();
        if !want.is_empty() && !identity_matches(&key, want) {
            continue;
        }
        let hash = if key.algorithm().is_rsa() { rsa_hash } else { None };
        if let Ok(r) = h.authenticate_publickey_with(user, key, hash, &mut agent).await
            && r.success()
        {
            return true;
        }
    }
    false
}

#[cfg(windows)]
async fn try_agent(h: &mut Handle<Client>, user: &str, rsa_hash: Option<russh::keys::HashAlg>, o: &SshOptions) -> bool {
    let Some(path) = agent_path(o) else { return false };
    let Ok(mut agent) = russh::keys::agent::client::AgentClient::connect_named_pipe(&path).await else { return false };
    let Ok(ids) = agent.request_identities().await else { return false };
    let want = o.agent_identity.trim();
    for id in ids {
        let key = id.public_key().into_owned();
        if !want.is_empty() && !identity_matches(&key, want) {
            continue;
        }
        let hash = if key.algorithm().is_rsa() { rsa_hash } else { None };
        if let Ok(r) = h.authenticate_publickey_with(user, key, hash, &mut agent).await
            && r.success()
        {
            return true;
        }
    }
    false
}

/// `want` is an OpenSSH public key line or a `SHA256:...` fingerprint.
fn identity_matches(key: &russh::keys::PublicKey, want: &str) -> bool {
    if want.starts_with("SHA256:") {
        return key.fingerprint(russh::keys::HashAlg::Sha256).to_string() == want;
    }
    let data = want.split_whitespace().nth(1).unwrap_or(want);
    key.to_openssh().map(|s| s.split_whitespace().nth(1) == Some(data)).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::password_prompt;

    #[test]
    fn two_factor_detection() {
        assert!(password_prompt(&["Password: "], "", "", ""));
        assert!(!password_prompt(&["Verification code: "], "", "", ""));
        assert!(password_prompt(&[""], "", "", ""));
        assert!(!password_prompt(&[""], "", "Enter your OTP", ""));
        assert!(password_prompt(&[""], "", "Enter your OTP", "access token"));
        assert!(!password_prompt(&[""], "Access Token", "", "verification code,access token"));
    }
}
