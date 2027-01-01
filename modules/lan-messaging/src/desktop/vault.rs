use super::*;
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Component, Prefix},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};
use zeroize::{Zeroize, Zeroizing};

fn dpapi(bytes: &[u8], seal: bool) -> anyhow::Result<Zeroizing<Vec<u8>>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // 输入缓冲在同步调用期间有效，系统分配的输出只在复制后用 LocalFree 释放一次。
    let ok = unsafe {
        if seal {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        }
    };
    anyhow::ensure!(
        ok != 0 && !out.pbData.is_null(),
        "Windows 无法保护或还原设备身份，已停止操作"
    );
    let result = unsafe {
        let bytes = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let copy = Zeroizing::new(bytes.to_vec());
        bytes.zeroize();
        LocalFree(out.pbData.cast());
        copy
    };
    Ok(result)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Vault {
    pub version: u32,
    pub profile: Profile,
    pub hub_key: Option<String>,
}
pub(super) struct Directory {
    pub root: PathBuf,
    _lease: File,
}
impl Directory {
    pub fn open(root: &Path) -> anyhow::Result<Self> {
        let root = std::path::absolute(root)?;
        let Some(Component::Prefix(prefix)) = root.components().next() else {
            anyhow::bail!("请选择本地目录")
        };
        anyhow::ensure!(
            matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)),
            "不支持网络共享目录"
        );
        fs::create_dir_all(&root)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("running.lock"))?;
        file.try_lock()
            .map_err(|_| anyhow::anyhow!("此设备目录已由另一个进程使用"))?;
        Ok(Self { root, _lease: file })
    }
    pub fn read(&self) -> anyhow::Result<Option<Vault>> {
        let file = self.root.join("identity.dpapi");
        let exists = |name: &str| self.root.join(name).try_exists();
        if !file.try_exists()? {
            anyhow::ensure!(
                !exists("client.db")? && !exists("hub.db")?,
                "本库缺少设备身份，已停止初始化"
            );
            return Ok(None);
        }
        anyhow::ensure!(file.metadata()?.len() <= 32768, "身份文件超出上限");
        let value: Vault = serde_json::from_slice(&dpapi(&fs::read(file)?, false)?)?;
        anyhow::ensure!(
            value.version == 1
                && exists("client.db")?
                && (value.hub_key.is_some() == exists("hub.db")?),
            "设备库不完整或版本不兼容"
        );
        Ok(Some(value))
    }
    pub fn save(&self, vault: &Vault) -> anyhow::Result<()> {
        let plaintext = Zeroizing::new(serde_json::to_vec(vault)?);
        let body = dpapi(&plaintext, true)?;
        let file = self.root.join("identity.dpapi");
        let mut dst = File::create_new(&file)?;
        dst.write_all(&body)?;
        dst.sync_all()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_user_vault_fails_closed_on_modified_file_and_parallel_open() {
        let tmp = tempfile::tempdir().unwrap();
        let locked = Directory::open(tmp.path()).unwrap();
        assert!(Directory::open(tmp.path()).is_err());
        let data = b"local-only";
        let mut sealed = dpapi(data, true).unwrap();
        assert!(!sealed.windows(data.len()).any(|w| w == data));
        assert_eq!(dpapi(&sealed, false).unwrap().as_slice(), data);
        let i = sealed.len() - 1;
        sealed[i] ^= 1;
        assert!(dpapi(&sealed, false).is_err());
        fs::write(tmp.path().join("client.db"), []).unwrap();
        assert!(locked.read().is_err());
    }
}
