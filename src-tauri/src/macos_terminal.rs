use std::{
    io::Write,
    os::unix::{ffi::OsStrExt, fs::PermissionsExt},
    path::{Path, PathBuf},
};

#[cfg(feature = "desktop")]
pub(super) async fn choose_project(
    window: &tauri::WebviewWindow,
) -> Result<Option<PathBuf>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::NSString;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let selected = (|| -> Result<_, String> {
                let panel = NSOpenPanel::openPanel(
                    MainThreadMarker::new().ok_or("无法打开项目文件夹选择器。")?,
                );
                panel.setTitle(Some(&NSString::from_str("选择 Codex 的项目文件夹")));
                panel.setCanChooseFiles(false);
                panel.setCanChooseDirectories(true);
                panel.setAllowsMultipleSelection(false);
                if panel.runModal() != NSModalResponseOK {
                    return Ok(None);
                }
                panel
                    .URL()
                    .and_then(|url| url.to_file_path())
                    .map(Some)
                    .ok_or_else(|| "无法读取所选文件夹。".into())
            })();
            let _ = sender.send(selected);
        })
        .map_err(|_| "无法显示项目文件夹选择器。")?;
    receiver.await.map_err(|_| "项目文件夹选择器已关闭。")?
}

fn quote(path: &Path) -> Vec<u8> {
    let mut out = vec![b'\''];
    for &byte in path.as_os_str().as_bytes() {
        if byte == b'\'' {
            out.extend_from_slice(b"'\\''");
        } else {
            out.push(byte);
        }
    }
    out.push(b'\'');
    out
}

fn launcher(dir: &Path, binary: &Path, project: &Path, home: &Path) -> Result<PathBuf, String> {
    if !project.is_absolute() || !project.is_dir() {
        return Err("所选项目文件夹已移动或无法访问。".into());
    }
    if !binary.is_absolute() || !binary.is_file() || !home.is_absolute() {
        return Err("Codex 程序或配置目录无效。".into());
    }
    let package = binary
        .parent()
        .and_then(Path::parent)
        .ok_or("Codex 安装目录无效。")?;
    crate::storage::private_dir(dir)?;
    let mut file = tempfile::Builder::new()
        .prefix("Codex-")
        .suffix(".command")
        .tempfile_in(dir)
        .map_err(|_| "无法创建本次终端启动文件。")?;
    // LaunchServices gives Terminal a file URL, not a command line. Only literal paths go into this single-use script.
    let script = [b"#!/bin/sh\n/bin/rm -f -- \"$0\"\nunset CODEX_MANAGED_BY_NPM CODEX_MANAGED_BY_BUN\nexport CODEX_HOME=".as_slice(),
        &quote(home), b"\nexport CODEX_MANAGED_PACKAGE_ROOT=", &quote(package), b"\nexport PATH=", &quote(&package.join("codex-path")),
        b":\"$PATH\"\ncd ", &quote(project), b" || exit 1\nexec ", &quote(binary), b"\n"].concat();
    file.write_all(&script)
        .and_then(|_| {
            file.as_file()
                .set_permissions(std::fs::Permissions::from_mode(0o700))
        })
        .map_err(|_| "无法准备终端启动文件。")?;
    file.into_temp_path()
        .keep()
        .map_err(|_| "无法保留终端启动文件。".into())
}

#[cfg(feature = "desktop")]
pub(super) fn open(dir: &Path, binary: &Path, project: &Path, home: &Path) -> Result<(), String> {
    let file = launcher(dir, binary, project, home)?;
    let result = std::process::Command::new("/usr/bin/open")
        .args(["-b", "com.apple.Terminal"])
        .arg(&file)
        .status();
    if result.is_ok_and(|s| s.success()) {
        return Ok(());
    }
    let _ = std::fs::remove_file(file);
    Err("macOS 未能打开系统终端。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, process::Command};
    #[test]
    fn launcher_preserves_literal_paths_environment_and_cleans_itself() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let package = root.join("牛牛 ' package");
        let bin = package.join("bin/codex");
        fs::create_dir_all(bin.parent().unwrap()).unwrap();
        fs::write(&bin, b"#!/bin/sh\nprintf '%s\\0' \"$PWD\" \"$CODEX_HOME\" \"$CODEX_MANAGED_PACKAGE_ROOT\" \"${PATH%%:*}\" \"${CODEX_MANAGED_BY_NPM-unset}\"\n").unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        let project = root.join("中文 ' & $(touch INJECTED) `touch INJECTED`\nproject");
        let home = root.join("' separate config");
        fs::create_dir(&project).unwrap();
        let dir = root.join("terminal");
        let file = launcher(&dir, &bin, &project, &home).unwrap();
        let result = Command::new(&file)
            .current_dir(&root)
            .env("CODEX_MANAGED_BY_NPM", "1")
            .output()
            .unwrap();
        assert!(result.status.success());
        let paths = [&project, &home, &package, &package.join("codex-path")]
            .map(|p| p.to_str().unwrap().to_owned());
        assert_eq!(
            result.stdout,
            format!("{}\0unset\0", paths.join("\0")).as_bytes()
        );
        assert!(
            !file.exists() && !root.join("INJECTED").exists() && !project.join("INJECTED").exists()
        );
        assert!(launcher(&dir, &bin, &root.join("missing"), &home).is_err());
    }
}
