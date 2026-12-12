// 系统字体枚举（Windows GDI）：给 Office 字体下拉提供完整、真实的字体族列表。
// why: WebView 的 Local Font Access 需要用户授权，桌面端不希望弹权限框；
// GDI 的 EnumFontFamiliesExW 是只读枚举，无 UI、无网络。

/// 前端 invoke('system_list_fonts') 的入口；无参数、只读。
#[tauri::command]
pub fn system_list_fonts() -> Vec<String> {
    list_system_fonts()
}

/// 枚举本机已安装字体族；失败或非 Windows 时返回空数组。
pub fn list_system_fonts() -> Vec<String> {
    #[cfg(windows)]
    {
        windows_fonts()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(windows)]
fn windows_fonts() -> Vec<String> {
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::{
        EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW, SYMBOL_CHARSET,
        TEXTMETRICW,
    };

    unsafe extern "system" fn collect(
        logfont: *const LOGFONTW,
        _metric: *const TEXTMETRICW,
        _font_type: u32,
        lparam: LPARAM,
    ) -> i32 {
        if logfont.is_null() {
            return 1;
        }
        let font = &*logfont;
        // 符号字体（Wingdings / 图标等）不进入文档字体列表
        if font.lfCharSet == SYMBOL_CHARSET {
            return 1;
        }
        let len = font
            .lfFaceName
            .iter()
            .position(|&ch| ch == 0)
            .unwrap_or(font.lfFaceName.len());
        if len == 0 {
            return 1;
        }
        let name = String::from_utf16_lossy(&font.lfFaceName[..len]);
        // "@" 前缀是 CJK 竖排变体，Word 也不展示
        if name.starts_with('@') {
            return 1;
        }
        let out = &mut *(lparam.0 as *mut Vec<String>);
        out.push(name);
        1
    }

    let mut fonts: Vec<String> = Vec::new();
    unsafe {
        let hdc = GetDC(None);
        if hdc.is_invalid() {
            return fonts;
        }
        let logfont = LOGFONTW {
            lfCharSet: DEFAULT_CHARSET,
            ..Default::default()
        };
        EnumFontFamiliesExW(
            hdc,
            &logfont,
            Some(collect),
            LPARAM(&mut fonts as *mut Vec<String> as isize),
            0,
        );
        let _ = ReleaseDC(None, hdc);
    }

    let mut seen = std::collections::HashSet::new();
    fonts.retain(|name| {
        let key = name.to_lowercase();
        if key.is_empty() || !seen.insert(key) {
            return false;
        }
        true
    });
    fonts
}

#[cfg(all(test, windows))]
mod tests {
    use super::list_system_fonts;

    #[test]
    fn lists_installed_fonts() {
        let fonts = list_system_fonts();
        println!("system fonts: {}", fonts.len());
        assert!(fonts.iter().any(|name| !name.is_empty()));
    }
}
