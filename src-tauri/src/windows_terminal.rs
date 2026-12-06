use std::{
    env,
    ffi::{OsStr, OsString},
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
};
use windows::{
    core::{w, Error, HRESULT, HSTRING, PWSTR},
    Win32::{
        Foundation::{CloseHandle, ERROR_CANCELLED, HWND},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            Threading::{
                CreateProcessW, CREATE_NEW_CONSOLE, CREATE_UNICODE_ENVIRONMENT,
                PROCESS_INFORMATION, STARTUPINFOW,
            },
        },
        UI::Shell::{
            FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR,
            FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
        },
    },
};

fn choose_project(owner: HWND) -> windows::core::Result<Option<PathBuf>> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        // Release all dialog interfaces before uninitializing this worker's COM apartment.
        let selected = (|| {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                dialog.GetOptions()?
                    | FOS_PICKFOLDERS
                    | FOS_FORCEFILESYSTEM
                    | FOS_PATHMUSTEXIST
                    | FOS_NOCHANGEDIR,
            )?;
            dialog.SetTitle(w!("选择 Codex 的项目文件夹"))?;
            if let Err(error) = dialog.Show(Some(owner)) {
                if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                    return Ok(None);
                }
                return Err(error);
            }
            let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let selected = PathBuf::from(OsString::from_wide(path.as_wide()));
            CoTaskMemFree(Some(path.0.cast()));
            Ok(Some(selected))
        })();
        CoUninitialize();
        selected
    }
}

fn child_environment(codex_home: &Path, package: &Path) -> Vec<u16> {
    let mut entries: Vec<_> = env::vars_os()
        .filter(|(name, _)| {
            let name = name.to_string_lossy().to_ascii_uppercase();
            name != "CODEX_HOME"
                && name != "CODEX_MANAGED_PACKAGE_ROOT"
                && !name.starts_with("CODEX_MANAGED_BY_")
        })
        .collect();
    entries.push(("CODEX_HOME".into(), codex_home.as_os_str().to_owned()));
    entries.push((
        "CODEX_MANAGED_PACKAGE_ROOT".into(),
        package.as_os_str().to_owned(),
    ));
    entries.sort_by_cached_key(|(name, _)| name.to_string_lossy().to_uppercase());
    let mut block = Vec::new();
    for (name, value) in entries {
        block.extend(name.encode_wide());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

fn start(binary: &Path, project: &Path, codex_home: &Path) -> Result<(), String> {
    if !project.is_absolute() || !project.is_dir() {
        return Err("所选项目文件夹已移动或无法访问。".into());
    }
    let package = binary
        .parent()
        .and_then(Path::parent)
        .ok_or("Codex 安装目录无效。")?;
    let environment = child_environment(codex_home, package);
    let exe = HSTRING::from(binary.as_os_str());
    let cwd = HSTRING::from(project.as_os_str());
    let mut command_line: Vec<u16> = OsStr::new("\"")
        .encode_wide()
        .chain(binary.as_os_str().encode_wide())
        .chain([b'"' as u16, 0])
        .collect();
    let startup = STARTUPINFOW {
        cb: size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut process = PROCESS_INFORMATION::default();
    unsafe {
        // A GUI parent may have redirected or missing handles. Windows supplies the new
        // terminal's own stdin/stdout/stderr when STARTF_USESTDHANDLES is left unset.
        CreateProcessW(
            &exe,
            Some(PWSTR(command_line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_NEW_CONSOLE | CREATE_UNICODE_ENVIRONMENT,
            Some(environment.as_ptr().cast()),
            &cwd,
            &startup,
            &mut process,
        )
        .map_err(|e: Error| format!("Windows 无法启动随包的 Codex：{e}"))?;
        let _ = CloseHandle(process.hThread);
        let _ = CloseHandle(process.hProcess);
    }
    Ok(())
}

pub(super) fn open(owner: isize, binary: &Path, codex_home: &Path) -> Result<(), String> {
    let project = choose_project(HWND(owner as *mut _))
        .map_err(|e| format!("无法打开项目文件夹选择器：{e}"))?;
    if let Some(project) = project {
        start(binary, &project, codex_home)?;
    }
    Ok(())
}
