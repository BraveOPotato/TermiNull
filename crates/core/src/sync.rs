//! Settings sync transports (electerm's electerm-sync + webdav-sync).
//!
//! The data is a flat set of files (`bookmarks.json`, `userConfig.json`, ...).
//! Gist-like targets (github, gitee, custom, cloud) store them as one gist;
//! WebDAV stores them under `<server>/electerm/`. Which files to send and what
//! to do with what comes back is the UI's business.
//!
//! The sync password uses electerm's format, `gcm:<iv>:<salt>:<tag>:<ct>` (hex,
//! scrypt N=16384 r=8 p=1), so the same gist works with electerm itself.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

use crate::{Error, Result};

const UA: &str = concat!("electerm-rs/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Target {
    Github { token: String, gist_id: String },
    Gitee { token: String, gist_id: String },
    /// your own server; `token` is the JWT secret, `user_id` goes in the JWT
    #[serde(rename_all = "camelCase")]
    Custom { token: String, api_url: String, user_id: String },
    #[serde(rename_all = "camelCase")]
    Cloud { token: String, api_url: String },
    #[serde(rename_all = "camelCase")]
    Webdav { server_url: String, username: String, password: String, #[serde(default)] skip_verify: bool },
}

#[derive(Debug, Clone, Deserialize)]
pub struct Request {
    pub target: Target,
    #[serde(default)]
    pub proxy: String,
}

#[derive(Debug, Default, Serialize)]
pub struct Remote {
    /// gist id / html url, when the target is a gist
    pub id: Option<String>,
    pub url: Option<String>,
    pub files: BTreeMap<String, String>,
}

fn client(req: &Request) -> Result<reqwest::Client> {
    let mut b = reqwest::Client::builder()
        .user_agent(UA)
        .timeout(Duration::from_secs(60))
        .no_proxy();
    if !req.proxy.is_empty() {
        b = b.proxy(reqwest::Proxy::all(&req.proxy).map_err(|e| Error::msg(format!("proxy: {e}")))?);
    }
    if let Target::Webdav { server_url, skip_verify, .. } = &req.target {
        b = b.danger_accept_invalid_certs(*skip_verify);
        // credentials go with every request: never follow a redirect off the server
        let origin = origin(server_url)?;
        b = b.redirect(reqwest::redirect::Policy::custom(move |a| {
            if a.url().origin().ascii_serialization() == origin { a.follow() } else { a.error("WebDAV redirects must stay on the configured server origin.") }
        }));
    }
    b.build().map_err(|e| Error::msg(e.to_string()))
}

fn origin(url: &str) -> Result<String> {
    Ok(reqwest::Url::parse(url).map_err(|e| Error::msg(format!("url: {e}")))?.origin().ascii_serialization())
}

async fn send(rb: reqwest::RequestBuilder) -> Result<String> {
    let res = rb.send().await.map_err(|e| Error::msg(e.to_string()))?;
    let status = res.status();
    let body = res.text().await.unwrap_or_default();
    if !status.is_success() {
        let mut b = body.trim().to_string();
        if b.len() > 300 {
            b = format!("{}... ({} chars)", b.chars().take(300).collect::<String>(), b.len());
        }
        return Err(Error::msg(format!("status: {}\n{b}", status.as_u16())));
    }
    Ok(body)
}

/// HS256/384/512 JWT, as electerm-sync signs it (`exp` is in ms there, keep it)
fn jwt(secret: &str, alg: &str, user_id: &str) -> Result<String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap();
    let head = B64URL.encode(json!({ "alg": alg, "typ": "JWT" }).to_string());
    let body = B64URL.encode(
        json!({ "id": user_id, "exp": now.as_millis() as u64 + 1_000_000, "iat": now.as_secs() }).to_string(),
    );
    let msg = format!("{head}.{body}");
    fn sign<D: hmac::EagerHash>(k: &[u8], m: &[u8]) -> Vec<u8> {
        let mut mac = Hmac::<D>::new_from_slice(k).expect("hmac takes any key length");
        mac.update(m);
        mac.finalize().into_bytes().to_vec()
    }
    let k = secret.as_bytes();
    let sig = match alg {
        "HS256" => sign::<sha2::Sha256>(k, msg.as_bytes()),
        "HS384" => sign::<sha2::Sha384>(k, msg.as_bytes()),
        "HS512" => sign::<sha2::Sha512>(k, msg.as_bytes()),
        _ => return Err(Error::msg(format!("unsupported jwt algorithm {alg}"))),
    };
    Ok(format!("{msg}.{}", B64URL.encode(sig)))
}

/// gist-like targets: (endpoint, Authorization header)
fn gist_endpoint(t: &Target) -> Result<(String, String)> {
    Ok(match t {
        Target::Github { token, gist_id } => (format!("https://api.github.com/gists/{gist_id}"), format!("token {token}")),
        Target::Gitee { token, gist_id } => (format!("https://gitee.com/api/v5/gists/{gist_id}"), format!("token {token}")),
        Target::Custom { token, api_url, user_id } => {
            // electerm packs `secret####url####userId[####alg]`; the alg may ride on the user id field
            let (uid, alg) = user_id.split_once("####").unwrap_or((user_id, "HS256"));
            (api_url.clone(), format!("Bearer {}", jwt(token, alg, uid)?))
        }
        Target::Cloud { token, api_url } => (api_url.clone(), format!("Bearer {token}")),
        Target::Webdav { .. } => unreachable!(),
    })
}

fn dav_url(server: &str, path: &str) -> String {
    format!("{}/{path}", server.trim_end_matches('/'))
}

pub async fn test(req: &Request) -> Result<()> {
    let c = client(req)?;
    match &req.target {
        Target::Webdav { server_url, username, password, .. } => {
            let m = reqwest::Method::from_bytes(b"PROPFIND").unwrap();
            send(c.request(m, dav_url(server_url, "")).basic_auth(username, Some(password)).header("Depth", "0")).await?;
        }
        Target::Github { token, .. } | Target::Gitee { token, .. } => {
            let base = if matches!(req.target, Target::Github { .. }) { "https://api.github.com" } else { "https://gitee.com/api/v5" };
            send(c.get(format!("{base}/gists?per_page=1")).header("Authorization", format!("token {token}"))).await?;
        }
        t => {
            let (url, auth) = gist_endpoint(t)?;
            send(c.post(url).header("Authorization", auth)).await?;
        }
    }
    Ok(())
}

/// `names`: the files wanted (WebDAV has no listing; gists return everything)
pub async fn download(req: &Request, names: &[String]) -> Result<Remote> {
    let c = client(req)?;
    if let Target::Webdav { server_url, username, password, .. } = &req.target {
        let mut files = BTreeMap::new();
        for n in names {
            let res = c
                .get(dav_url(server_url, &format!("electerm/{n}")))
                .basic_auth(username, Some(password))
                .send()
                .await
                .map_err(|e| Error::msg(e.to_string()))?;
            if res.status() == reqwest::StatusCode::NOT_FOUND {
                continue;
            }
            if !res.status().is_success() {
                return Err(Error::msg(format!("GET {n} returned {}", res.status().as_u16())));
            }
            files.insert(n.clone(), res.text().await.map_err(|e| Error::msg(e.to_string()))?);
        }
        return Ok(Remote { files, ..Default::default() });
    }
    let (url, auth) = gist_endpoint(&req.target)?;
    let gist: Value = serde_json::from_str(&send(c.get(url).header("Authorization", &auth)).await?)?;
    let mut files = BTreeMap::new();
    if let Some(fs) = gist["files"].as_object() {
        for (name, f) in fs {
            let content = match (f["truncated"].as_bool(), f["raw_url"].as_str()) {
                // github cuts files over 1MB out of the gist response
                (Some(true), Some(raw)) => send(c.get(raw).header("Authorization", &auth)).await?,
                _ => f["content"].as_str().unwrap_or_default().to_string(),
            };
            files.insert(name.clone(), content);
        }
    }
    let s = |k: &str| gist[k].as_str().map(str::to_string);
    Ok(Remote { id: s("id"), url: s("html_url"), files })
}

pub async fn upload(req: &Request, files: &BTreeMap<String, String>) -> Result<()> {
    let c = client(req)?;
    if let Target::Webdav { server_url, username, password, .. } = &req.target {
        let res = c
            .request(reqwest::Method::from_bytes(b"MKCOL").unwrap(), dav_url(server_url, "electerm"))
            .basic_auth(username, Some(password))
            .send()
            .await
            .map_err(|e| Error::msg(e.to_string()))?;
        // 201 created, 405 already there
        if !matches!(res.status().as_u16(), 200 | 201 | 405) {
            return Err(Error::msg(format!("MKCOL electerm returned {}", res.status().as_u16())));
        }
        for (n, content) in files {
            let put = c
                .put(dav_url(server_url, &format!("electerm/{n}")))
                .basic_auth(username, Some(password))
                .header("Content-Type", "application/json; charset=utf-8")
                .body(content.clone());
            send(put).await.map_err(|e| Error::msg(format!("Failed to upload {n}: {e}")))?;
        }
        return Ok(());
    }
    let (url, auth) = gist_endpoint(&req.target)?;
    let body = json!({
        "description": "sync electerm data",
        "files": files.iter().map(|(k, v)| (k.clone(), json!({ "content": v }))).collect::<serde_json::Map<_, _>>(),
    });
    let rb = if matches!(req.target, Target::Github { .. } | Target::Gitee { .. }) { c.patch(url) } else { c.put(url) };
    send(rb.header("Authorization", auth).header("Content-Type", "application/json").body(body.to_string())).await?;
    Ok(())
}

// ---------- sync password (electerm enc.js) ----------

fn key(pass: &str, salt: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 32];
    scrypt::scrypt(pass.as_bytes(), salt, &scrypt::Params::new(14, 8, 1).unwrap(), &mut k).expect("32-byte output");
    k
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(s: &str) -> Result<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return Err(Error::msg("bad hex"));
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| Error::msg("bad hex"))).collect()
}

pub fn encrypt(plain: &str, pass: &str) -> String {
    let mut iv = [0u8; 12];
    let mut salt = [0u8; 16];
    getrandom::fill(&mut iv).expect("os random source");
    getrandom::fill(&mut salt).expect("os random source");
    let mut ct = Aes256Gcm::new(&key(pass, &salt).into()).encrypt(&Nonce::from(iv), plain.as_bytes()).expect("aes-gcm");
    let tag = ct.split_off(ct.len() - 16);
    format!("gcm:{}:{}:{}:{}", hex(&iv), hex(&salt), hex(&tag), hex(&ct))
}

/// ponytail: electerm's pre-gcm format (aes-192-cbc, static iv) is not read; re-upload from electerm if a gist still has it
pub fn decrypt(data: &str, pass: &str) -> Result<String> {
    let parts: Vec<&str> = data.split(':').collect();
    let [ "gcm", iv, salt, tag, ct ] = parts[..] else {
        return Err(Error::msg("sync data is in an unsupported encryption format"));
    };
    let iv: [u8; 12] = unhex(iv)?.try_into().map_err(|_| Error::msg("bad iv"))?;
    let mut buf = unhex(ct)?;
    buf.extend(unhex(tag)?);
    let plain = Aes256Gcm::new(&key(pass, &unhex(salt)?).into())
        .decrypt(&Nonce::from(iv), buf.as_slice())
        .map_err(|_| Error::msg("wrong sync password, or the data is corrupted"))?;
    String::from_utf8(plain).map_err(|e| Error::msg(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip() {
        let e = encrypt("[{\"id\":\"ü\"}]", "pw");
        assert!(e.starts_with("gcm:"));
        assert_eq!(decrypt(&e, "pw").unwrap(), "[{\"id\":\"ü\"}]");
        assert!(decrypt(&e, "nope").is_err());
    }

    /// made by electerm's enc.js: encryptAsync('[1,2]', 'secret')
    #[test]
    fn reads_electerm_ciphertext() {
        let e = "gcm:51b83687c5feb66510d246bc:130fa47e2c7cfa297230372583ed8bc8:2f8857954bb6b3209dc709a620b6c256:a39fc45653";
        assert_eq!(decrypt(e, "secret").unwrap(), "[1,2]");
    }

    #[test]
    fn jwt_shape() {
        let t = jwt("s", "HS256", "u1").unwrap();
        assert_eq!(t.split('.').count(), 3);
        assert!(jwt("s", "RS256", "u").is_err());
    }
}
