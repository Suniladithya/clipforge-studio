fn main() {
    // Declaring the app's commands here makes Tauri generate a permission for each
    // one, so a command is only callable from a window whose capability allows it.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_system_info",
            "import_media",
            "list_media",
            "remove_media",
            "retry_media",
            "retry_proxy",
            "load_project",
            "save_project",
            "render_frame",
            "export_frame",
            "choose_export_destination",
            "start_export",
            "cancel_export",
            "reveal_export",
            "export_capabilities",
        ]),
    ))
    .expect("failed to run tauri-build");
}
