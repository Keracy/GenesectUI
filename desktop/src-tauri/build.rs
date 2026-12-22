fn main() {
    println!("cargo:rerun-if-changed=icons/manaphy.png");
    // A single 256x256 PNG in an ICO container, for Explorer's icon resource.
    let png = include_bytes!("icons/manaphy.png");
    let mut ico = vec![0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0];
    ico.extend((png.len() as u32).to_le_bytes());
    ico.extend(22u32.to_le_bytes());
    ico.extend(png);
    let path = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("manaphy.ico");
    std::fs::write(&path, ico).unwrap();
    let path = path.strip_prefix(env!("CARGO_MANIFEST_DIR")).unwrap_or(&path);
    let windows = tauri_build::WindowsAttributes::new().append_rc_content(format!(
        r#"32513 ICON "{}""#, path.to_string_lossy().replace('\\', "/")
    ));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).unwrap();
}
