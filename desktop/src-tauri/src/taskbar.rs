use windows::Win32::{
    Foundation::HWND,
    Storage::EnhancedStorage::{
        PKEY_AppUserModel_ID as ID, PKEY_AppUserModel_RelaunchCommand as COMMAND,
        PKEY_AppUserModel_RelaunchDisplayNameResource as NAME,
        PKEY_AppUserModel_RelaunchIconResource as ICON,
    },
    System::Com::StructuredStorage::PROPVARIANT,
    UI::Shell::PropertiesSystem::{
        IPropertyStore, PSCoerceToCanonicalValue, SHGetPropertyStoreForWindow,
    },
};

// Explorer uses the group's relaunch icon even if WM_GETICON returns the right image.
pub fn update(hwnd: HWND, name: &str, light: bool) -> Result<(), Box<dyn std::error::Error>> {
    let exe = std::env::current_exe()?;
    let command = format!(r#""{}""#, exe.display());
    // Tauri's default icon is 32512. build.rs adds Manaphy at 32513.
    let resource = format!("{},-{}", exe.display(), if light { 32513 } else { 32512 });
    // Explorer caches a group's first icon for the lifetime of its AppUserModelID.
    let mode = if cfg!(debug_assertions) { "Dev" } else { "Release" };
    let id = format!("Local.Genesect.Studio.{mode}.{name}");
    // SAFETY: the live main window and its property store stay on the UI thread.
    // Set the ID last so the shell has all relaunch properties when grouping.
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd)?;
        for (key, text) in [(COMMAND, command.as_str()), (NAME, name), (ICON, &resource), (ID, &id)] {
            let mut value = PROPVARIANT::from(text);
            PSCoerceToCanonicalValue(&key, &mut value)?;
            store.SetValue(&key, &value)?;
        }
    }
    Ok(())
}

pub fn clear(hwnd: HWND) -> windows::core::Result<()> {
    // SAFETY: release the window properties on the UI thread before destruction.
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd)?;
        for key in [ID, ICON, NAME, COMMAND] {
            store.SetValue(&key, &PROPVARIANT::default())?;
        }
    }
    Ok(())
}
