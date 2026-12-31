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
            "new_project",
            "open_project_dialog",
            "open_recent_project",
            "save_project_file",
            "discard_project_changes",
            "recent_projects",
            "remove_recent_project",
            "list_templates",
            "save_template",
            "delete_template",
            "read_subtitles_dialog",
            "write_subtitles_dialog",
            "relink_media",
            "relink_folder",
            "media_waveform",
            "request_reverse",
            "render_frame",
            "export_frame",
            "choose_export_destination",
            "start_export",
            "cancel_export",
            "reveal_export",
            "write_export_subtitles",
            "export_capabilities",
        ]),
    ))
    .expect("failed to run tauri-build");
}
