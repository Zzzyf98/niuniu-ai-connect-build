use super::LoginStore;
use core_foundation::base::TCFType;
use security_framework::{base::Error, os::macos::keychain::SecKeychain};
use security_framework_sys::{base::errSecItemNotFound, keychain_item::SecKeychainItemDelete};
use std::path::Path;
use zeroize::Zeroizing;

const SERVICE: &str = "cn.niuniuai3.connect/https://api.niuniuai3.cn/login/v1";
const SLOT: &str = "website-login";

fn keychain_error(e: Error) -> String {
    format!(
        "无法访问 macOS 钥匙串（{}）。请解锁钥匙串并允许连接器访问，或手动输入密码登录。",
        e.code()
    )
}

impl LoginStore {
    fn keychain(&self) -> Result<SecKeychain, String> {
        match &self.test_keychain {
            Some(keychain) => Ok(keychain.clone()),
            None => SecKeychain::default().map_err(keychain_error),
        }
    }
    pub(super) fn read_bytes(&self, _: &Path) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        match self.keychain()?.find_generic_password(SERVICE, SLOT) {
            Ok((bytes, _)) => Ok(Some(Zeroizing::new(bytes.to_vec()))),
            Err(e) if e.code() == errSecItemNotFound => Ok(None),
            Err(e) => Err(keychain_error(e)),
        }
    }
    pub(super) fn write_bytes(&self, _: &Path, clear: &[u8]) -> Result<(), String> {
        self.keychain()?
            .set_generic_password(SERVICE, SLOT, clear)
            .map_err(keychain_error)
    }
    pub(super) fn remove_bytes(&self, _: &Path) -> Result<(), String> {
        let item = match self.keychain()?.find_generic_password(SERVICE, SLOT) {
            Ok((_, item)) => item,
            Err(e) if e.code() == errSecItemNotFound => return Ok(()),
            Err(e) => return Err(keychain_error(e)),
        };
        // The high-level delete method discards OSStatus. Only report a successful logout/forget if the OS agreed.
        let status = unsafe { SecKeychainItemDelete(item.as_concrete_TypeRef()) };
        if status == 0 || status == errSecItemNotFound {
            Ok(())
        } else {
            Err(keychain_error(Error::from_code(status)))
        }
    }
    #[cfg(test)]
    pub(crate) fn isolated(dir: &Path) -> Self {
        use security_framework::os::macos::keychain::CreateOptions;
        let keychain = CreateOptions::new()
            .password("fixture-only")
            .create(dir.join("test.keychain"))
            .unwrap();
        Self {
            path: Some(dir.join("login-v1")),
            test_keychain: Some(keychain),
        }
    }
}
