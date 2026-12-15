//! ssh key pair generation (electerm's generate-ssh-key). Keys land next to the
//! user's other keys (`~/.ssh` by default) and existing files are never
//! overwritten: `id_ed25519` becomes `id_ed25519_1`.

use serde::{Deserialize, Serialize};
use ssh_key::{getrandom::SysRng, private::{KeypairData, RsaKeypair}, rand_core::UnwrapErr, Algorithm, EcdsaCurve, LineEnding, PrivateKey};
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KeygenOptions {
    /// ed25519 | rsa | ecdsa
    pub r#type: String,
    /// rsa: 2048 | 3072 | 4096, ecdsa: 256 | 384 | 521
    pub bits: u32,
    /// `~/.ssh` when empty
    pub dir: String,
    pub file_name: String,
    /// encrypts the private key (aes256-ctr + bcrypt, like ssh-keygen) when set
    pub passphrase: String,
    pub comment: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Generated {
    pub private_key_path: String,
    pub public_key_path: String,
    pub private_key: String,
    pub public_key: String,
    pub r#type: String,
}

fn expand(dir: &str) -> PathBuf {
    let home = dirs::home_dir().unwrap_or_default();
    match dir.trim() {
        "" => home.join(".ssh"),
        "~" => home,
        d => d.strip_prefix("~/").or_else(|| d.strip_prefix("~\\")).map(|r| home.join(r)).unwrap_or_else(|| d.into()),
    }
}

/// a bare file name: no directory part, nothing that escapes `dir`
fn file_name(name: &str, default: &str) -> String {
    let base = name.trim().rsplit(['/', '\\']).next().unwrap_or("");
    let base: String = base.chars().filter(|c| !"\0<>:\"|?*".contains(*c)).collect();
    match base.trim() {
        "" | "." | ".." => default.to_string(),
        b => b.to_string(),
    }
}

fn unique(dir: &Path, name: &str) -> crate::Result<PathBuf> {
    std::iter::once(dir.join(name))
        .chain((1..=100).map(|i| dir.join(format!("{name}_{i}"))))
        .find(|p| !p.exists() && !PathBuf::from(format!("{}.pub", p.display())).exists())
        .ok_or_else(|| crate::Error::msg(format!("too many keys named {name} in {}", dir.display())))
}

pub fn generate(o: KeygenOptions) -> crate::Result<Generated> {
    let ty = match o.r#type.as_str() { "rsa" | "ecdsa" => o.r#type.as_str(), _ => "ed25519" };
    let mut rng = UnwrapErr(SysRng);
    let mut key = match ty {
        "rsa" => {
            let bits = [2048, 3072, 4096].into_iter().find(|b| *b == o.bits).unwrap_or(2048);
            PrivateKey::new(KeypairData::from(RsaKeypair::random(&mut rng, bits as usize)?), "")?
        }
        "ecdsa" => {
            let curve = match o.bits { 384 => EcdsaCurve::NistP384, 521 => EcdsaCurve::NistP521, _ => EcdsaCurve::NistP256 };
            PrivateKey::random(&mut rng, Algorithm::Ecdsa { curve })?
        }
        _ => PrivateKey::random(&mut rng, Algorithm::Ed25519)?,
    };
    key.set_comment(o.comment.trim().chars().take(200).collect::<String>());
    // before encrypting: an encrypted key keeps its comment in the sealed part
    let public = key.public_key().to_openssh()?;
    if !o.passphrase.is_empty() {
        key = key.encrypt(&mut SysRng, o.passphrase.as_bytes())?;
    }
    let private = key.to_openssh(LineEnding::LF)?.to_string();

    let dir = expand(&o.dir);
    create_private_dir(&dir)?;
    let path = unique(&dir, &file_name(&o.file_name, &format!("id_{ty}")))?;
    let pub_path = PathBuf::from(format!("{}.pub", path.display()));
    let write = || -> std::io::Result<()> {
        write_private(&path, private.as_bytes())?;
        std::fs::write(&pub_path, format!("{public}\n"))
    };
    if let Err(e) = write() {
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&pub_path);
        return Err(e.into());
    }
    Ok(Generated {
        private_key_path: path.display().to_string(),
        public_key_path: pub_path.display().to_string(),
        private_key: private,
        public_key: public,
        r#type: ty.into(),
    })
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
    }
    #[cfg(not(unix))]
    std::fs::create_dir_all(dir)
}

/// 0600 from the start: ssh refuses a private key others can read
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    opts.open(path)?.write_all(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("terminull-keygen-{}", std::process::id()));
        let opts = |t: &str, pass: &str| KeygenOptions {
            r#type: t.into(), dir: dir.display().to_string(), file_name: "../k".into(),
            passphrase: pass.into(), comment: "me@host".into(), ..Default::default()
        };
        let a = generate(opts("ed25519", "")).unwrap();
        let b = generate(opts("ecdsa", "pw")).unwrap();
        assert!(a.private_key_path.ends_with("/k") && b.private_key_path.ends_with("/k_1"));
        assert!(a.public_key.starts_with("ssh-ed25519 ") && a.public_key.ends_with(" me@host"));
        assert!(b.public_key.starts_with("ecdsa-sha2-nistp256 ") && b.public_key.ends_with(" me@host"));
        let enc = PrivateKey::from_openssh(&b.private_key).unwrap();
        assert!(enc.is_encrypted() && enc.decrypt("pw").is_ok());
        assert_eq!(file_name(" .. ", "id_rsa"), "id_rsa");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
