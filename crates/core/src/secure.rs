//! Secrets at rest (electerm safe-storage / storage-key / auth).
//!
//! - Collections holding passwords are stored as `enc:<base64(nonce|aes-256-gcm)>`.
//!   The 32-byte key lives in the OS keyring (Keychain, Credential Manager,
//!   Secret Service). Where there is no keyring it is kept in a 0600 file next
//!   to the data, which only protects against other users, as in electerm.
//! - The login password is a PBKDF2-SHA512 verifier; it gates the UI and the
//!   data commands, it does not derive the storage key.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::{Error, Result};

pub const ENC_PREFIX: &[u8] = b"enc:";
const KEYRING_SERVICE: &str = "org.terminull.rs";
/// the service before the TermiNull rename; its key is still read
const OLD_KEYRING_SERVICE: &str = "org.electerm.rs";
const KEYRING_USER: &str = "storage-key";
/// marker in the key file: the real key is in the OS keyring
const IN_KEYRING: &str = "keyring";

fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).expect("os random source");
    b
}

pub struct Cipher(Aes256Gcm);

impl Cipher {
    pub fn new(key: &[u8; 32]) -> Self {
        Cipher(Aes256Gcm::new(key.into()))
    }

    pub fn encrypt(&self, plain: &[u8]) -> Vec<u8> {
        let nonce: [u8; 12] = random();
        let ct = self.0.encrypt(&Nonce::from(nonce), plain).expect("aes-gcm encrypt");
        let mut out = ENC_PREFIX.to_vec();
        out.extend(B64.encode([&nonce[..], &ct].concat()).into_bytes());
        out
    }

    /// `enc:` data is decrypted; anything else (plain JSON from before) passes through
    pub fn decrypt(&self, data: &[u8]) -> Result<Vec<u8>> {
        let Some(b64) = data.strip_prefix(ENC_PREFIX) else { return Ok(data.to_vec()) };
        let raw = B64.decode(b64).map_err(|e| Error::msg(format!("encrypted data: {e}")))?;
        if raw.len() < 12 {
            return Err(Error::msg("encrypted data: too short"));
        }
        let (nonce, ct) = raw.split_at(12);
        let nonce: [u8; 12] = nonce.try_into().unwrap();
        self.0
            .decrypt(&Nonce::from(nonce), ct)
            .map_err(|_| Error::msg("encrypted data: wrong storage key or corrupted file"))
    }
}

/// The storage key, created on first use. `keyring: false` skips the OS keyring.
pub fn storage_key(dir: &Path, keyring: bool) -> Result<[u8; 32]> {
    std::fs::create_dir_all(dir)?;
    let file = dir.join("storage-key");
    let decode = |s: &str| -> Result<[u8; 32]> {
        B64.decode(s.trim()).ok().and_then(|v| v.try_into().ok()).ok_or_else(|| Error::msg("storage key: bad format"))
    };
    let entry = || keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).ok();
    match std::fs::read_to_string(&file) {
        // never silently replace a key: data written with it would be lost
        Ok(s) if s.trim() == IN_KEYRING => {
            let pw = entry().and_then(|e| e.get_password().ok()).or_else(|| {
                // first start after the rename: copy the key to the new service
                let pw = keyring::Entry::new(OLD_KEYRING_SERVICE, KEYRING_USER).ok()?.get_password().ok()?;
                if let Some(e) = entry() { let _ = e.set_password(&pw); }
                Some(pw)
            }).ok_or_else(|| {
                Error::msg("storage key: the OS keyring holding it is unavailable (unlock it and restart)")
            })?;
            decode(&pw)
        }
        Ok(s) => decode(&s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let key: [u8; 32] = random();
            let in_keyring = keyring && entry().is_some_and(|e| e.set_password(&B64.encode(key)).is_ok());
            write_private(&file, if in_keyring { IN_KEYRING.to_string() } else { B64.encode(key) }.as_bytes())?;
            Ok(key)
        }
        Err(e) => Err(e.into()),
    }
}

pub fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(tmp, path)?;
    Ok(())
}

// ---------- login password ----------

const ROUNDS: u32 = 100_000;

#[derive(Serialize, Deserialize)]
struct Verifier {
    salt: String,
    hash: String,
}

fn hash(password: &str, salt: &[u8]) -> String {
    let out = pbkdf2::pbkdf2_hmac_array::<sha2::Sha512, 64>(password.as_bytes(), salt, ROUNDS);
    out.iter().map(|b| format!("{b:02x}")).collect()
}

pub struct LoginPassword(PathBuf);

impl LoginPassword {
    pub fn new(dir: &Path) -> Self {
        LoginPassword(dir.join("login-password.json"))
    }

    fn read(&self) -> Option<Verifier> {
        serde_json::from_slice(&std::fs::read(&self.0).ok()?).ok()
    }

    /// a password is set. An unreadable verifier counts as set: delete the file to reset.
    pub fn required(&self) -> bool {
        self.0.exists()
    }

    pub fn check(&self, password: &str) -> bool {
        let Some(v) = self.read() else { return false };
        let salt: Vec<u8> = (0..v.salt.len()).step_by(2).filter_map(|i| u8::from_str_radix(v.salt.get(i..i + 2)?, 16).ok()).collect();
        !password.is_empty() && constant_eq(hash(password, &salt).as_bytes(), v.hash.as_bytes())
    }

    /// '' removes the password
    pub fn set(&self, password: &str) -> Result<()> {
        if password.is_empty() {
            return match std::fs::remove_file(&self.0) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
                _ => Ok(()),
            };
        }
        let salt: [u8; 16] = random();
        let v = Verifier { salt: salt.iter().map(|b| format!("{b:02x}")).collect(), hash: hash(password, &salt) };
        write_private(&self.0, &serde_json::to_vec(&v)?)
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cipher_and_login() {
        let dir = std::env::temp_dir().join(format!("terminull-secure-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = storage_key(&dir, false).unwrap();
        assert_eq!(storage_key(&dir, false).unwrap(), key, "key is stable");
        let c = Cipher::new(&key);
        let enc = c.encrypt(b"[{\"password\":\"x\"}]");
        assert!(enc.starts_with(ENC_PREFIX) && !String::from_utf8_lossy(&enc).contains("password"));
        assert_eq!(c.decrypt(&enc).unwrap(), b"[{\"password\":\"x\"}]");
        assert_eq!(c.decrypt(b"[1]").unwrap(), b"[1]", "plain data still reads");
        assert!(Cipher::new(&[7; 32]).decrypt(&enc).is_err());

        let lp = LoginPassword::new(&dir);
        assert!(!lp.required());
        lp.set("s3cret").unwrap();
        assert!(lp.required() && lp.check("s3cret") && !lp.check("nope") && !lp.check(""));
        lp.set("").unwrap();
        assert!(!lp.required());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
