use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use zeroize::Zeroize;

#[cfg(target_os = "macos")]
mod macos;

#[derive(Deserialize, Serialize)]
pub struct SavedLogin {
    pub email: String,
    pub password: String,
    pub auto_login: bool,
}
impl Drop for SavedLogin {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginInfo {
    pub supported: bool,
    pub email: Option<String>,
    pub auto_login: bool,
}

#[derive(Clone, Default)]
pub struct LoginStore {
    path: Option<PathBuf>,
    #[cfg(target_os = "macos")]
    test_keychain: Option<security_framework::os::macos::keychain::SecKeychain>,
}
impl LoginStore {
    #[cfg(feature = "desktop")]
    pub fn for_paths(paths: &crate::storage::Paths) -> Self {
        #[cfg(windows)]
        {
            let dir = if paths.sandbox {
                Some(paths.home.join("AppData/Local"))
            } else {
                std::env::var_os("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .filter(|p| p.is_absolute())
                    .or_else(dirs::data_local_dir)
            };
            Self {
                path: dir.map(|dir| dir.join("NiuniuAI/Connect/login-v1.dpapi")),
            }
        }
        #[cfg(target_os = "macos")]
        {
            // A debug fixture must never look in the user's login keychain.
            Self {
                path: (!paths.sandbox).then(|| {
                    paths
                        .home
                        .join("Library/Application Support/NiuniuAI/Connect/login-v1")
                }),
                test_keychain: None,
            }
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = paths;
            Self::default()
        }
    }
    pub fn info(&self) -> Result<LoginInfo, String> {
        let saved = self.load()?;
        Ok(LoginInfo {
            supported: self.path.is_some(),
            auto_login: saved.as_ref().is_some_and(|s| s.auto_login),
            email: saved.as_ref().map(|s| s.email.clone()),
        })
    }
    pub fn load(&self) -> Result<Option<SavedLogin>, String> {
        let Some(path) = &self.path else {
            return Ok(None);
        };
        let Some(clear) = self.read_bytes(path)? else {
            return Ok(None);
        };
        if clear.len() > 1024 * 1024 {
            return Err("本机登录记录损坏，请清除后重新登录。".into());
        }
        let saved: SavedLogin = serde_json::from_slice(&clear)
            .map_err(|_| "无法读取本机登录信息，请清除后重新登录。")?;
        if saved.email.is_empty() || saved.password.is_empty() {
            return Err("本机登录记录无效，请清除后重新登录。".into());
        }
        Ok(Some(saved))
    }
    pub fn save(&self, saved: &SavedLogin) -> Result<(), String> {
        let _lock = self.write_lock()?;
        self.write(saved)
    }
    fn write_lock(&self) -> Result<File, String> {
        let dir = self
            .path
            .as_deref()
            .and_then(|p| p.parent())
            .ok_or("当前平台未启用安全密码存储。")?;
        crate::storage::private_dir(dir)?;
        let lock_path = dir.join("login-v1.lock");
        crate::storage::reject_symlink(&lock_path)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path)
            .map_err(|_| "无法打开登录记录锁。")?;
        FileExt::lock_exclusive(&lock).map_err(|_| "无法锁定登录记录。")?;
        Ok(lock)
    }
    fn write(&self, saved: &SavedLogin) -> Result<(), String> {
        let path = self.path.as_ref().ok_or("当前平台未启用安全密码存储。")?;
        let clear =
            zeroize::Zeroizing::new(serde_json::to_vec(saved).map_err(|_| "无法编码登录记录。")?);
        self.write_bytes(path, &clear)
    }
    pub fn forget(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        #[cfg(not(target_os = "macos"))]
        if !path.try_exists().map_err(|_| "无法检查本机登录记录。")? {
            return Ok(());
        }
        let _lock = self.write_lock()?;
        self.remove_bytes(path)
    }
    pub fn disable_auto(&self) -> Result<(), String> {
        self.update_auto(None)
    }
    pub fn disable_auto_for(&self, email: &str) -> Result<(), String> {
        self.update_auto(Some(email))
    }
    fn update_auto(&self, email: Option<&str>) -> Result<(), String> {
        if self.path.is_none() {
            return Ok(());
        }
        #[cfg(not(target_os = "macos"))]
        if !self
            .path
            .as_ref()
            .unwrap()
            .try_exists()
            .map_err(|_| "无法检查本机登录记录。")?
        {
            return Ok(());
        }
        let _lock = self.write_lock()?;
        if let Some(mut saved) = self.load()? {
            if saved.auto_login && email.is_none_or(|e| saved.email.eq_ignore_ascii_case(e)) {
                saved.auto_login = false;
                self.write(&saved)?;
            }
        }
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
impl LoginStore {
    fn read_bytes(&self, path: &Path) -> Result<Option<zeroize::Zeroizing<Vec<u8>>>, String> {
        crate::storage::reject_symlink(path)?;
        match std::fs::read(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("无法读取本机保存的登录信息。".into()),
            Ok(bytes) if bytes.len() > 1024 * 1024 => {
                Err("本机登录记录损坏，请清除后重新登录。".into())
            }
            Ok(bytes) => protect(&bytes, false).map(Some),
        }
    }
    fn write_bytes(&self, path: &Path, clear: &[u8]) -> Result<(), String> {
        crate::storage::atomic_write(path, &protect(clear, true)?)
    }
    fn remove_bytes(&self, path: &Path) -> Result<(), String> {
        crate::storage::reject_symlink(path)?;
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("无法清除本机的已保存密码。".into()),
        }
    }
    #[cfg(all(test, windows))]
    pub(super) fn isolated(dir: &Path) -> Self {
        Self {
            path: Some(dir.join("login-v1.dpapi")),
        }
    }
}

#[cfg(windows)]
fn protect(bytes: &[u8], encrypt: bool) -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
    use std::ptr;
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let blob = |data: &[u8]| CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr().cast_mut(),
    };
    let input = blob(bytes);
    let entropy = blob(b"cn.niuniuai3.connect/https://api.niuniuai3.cn/login/v1");
    let mut out = CRYPT_INTEGER_BLOB::default();
    // DPAPI uses the current Windows user. Input slices live through the call,
    // the result belongs to LocalAlloc and is cleared before LocalFree.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                ptr::null(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            return Err("Windows 无法保护或解锁此账号的登录记录。".into());
        }
        let buffer = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let result = zeroize::Zeroizing::new(buffer.to_vec());
        buffer.zeroize();
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}
#[cfg(not(any(windows, target_os = "macos")))]
fn protect(_: &[u8], _: bool) -> Result<zeroize::Zeroizing<Vec<u8>>, String> {
    Err("当前平台未启用安全密码存储。".into())
}
