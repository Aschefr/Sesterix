#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_dirs;
mod tray;
mod update_flow;
mod report_mail;
mod windows_hello;

use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind, MessageDialogButtons};
use std::time::Duration;
use std::sync::Mutex;
use std::path::PathBuf;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

struct SidecarState {
    // OLD WAY (ONEFILE)
    // child: Mutex<Option<tauri_plugin_shell::process::CommandChild>>,
    // NEW WAY (ONEDIR)
    child: Mutex<Option<std::process::Child>>,
    pid: Mutex<Option<u32>>,
}

fn kill_sidecar(state: &SidecarState) {
    // First, try the child.kill() method
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }

    // Fallback: force-kill the entire process tree by PID
    if let Ok(guard) = state.pid.lock() {
        if let Some(pid) = *guard {
            let _ = std::process::Command::new("taskkill")
                .args(["/T", "/F", "/PID", &pid.to_string()])
                .creation_flags(0x08000000) // CREATE_NO_WINDOW
                .output();
        }
    }

    // Ultimate fallback: kill by executable name (current and pre-rename)
    app_dirs::kill_engines();
}

/// Nettoie silencieusement les résidus des mises à jour précédentes.
/// N'efface QUE les fichiers générés par le mécanisme d'update Tauri/WiX :
///   - Fichiers .msi.partial dans %TEMP% liés à Sesterix (ou OmniBank, ancien nom)
///   - Caches d'extraction PyInstaller --onefile (_MEI* avec marqueur omnibank-api.exe)
///   - Fichiers update*.msi téléchargés par tauri-plugin-updater dans %TEMP%
///   - Fichiers Sesterix*.msi ou OmniBank*.msi dans %LOCALAPPDATA%\Temp
///   - Dossiers Sesterix-X.Y.Z-updater-* (ou OmniBank-…) de tauri-plugin-updater, chacun avec une copie du MSI
///
/// JAMAIS touchés : base de données, licence, configuration utilisateur.
fn cleanup_old_update_artifacts() {
    let temp_dir = match std::env::var("TEMP").or_else(|_| std::env::var("TMP")) {
        Ok(t) => PathBuf::from(t),
        Err(_) => return,
    };

    // 1. Résidus PyInstaller --onefile (_MEI*) des anciennes versions
    //    Ces dossiers sont créés à chaque lancement et non nettoyés si crash/update
    if let Ok(entries) = std::fs::read_dir(&temp_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with("_MEI") && entry.path().is_dir() {
                // Vérifier marqueur omnibank-api pour éviter de supprimer d'autres apps
                let api_marker = entry.path().join("omnibank-api.exe");
                if api_marker.exists() {
                    eprintln!("[cleanup] Suppression résidu PyInstaller: {:?}", entry.path());
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
    }

    // 2. Fichiers .msi partiels ou MSI Sesterix (ou OmniBank, ancien nom) résiduels dans %TEMP%
    if let Ok(entries) = std::fs::read_dir(&temp_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy().to_lowercase();
            let is_omnibank_msi = (name_str.contains("omnibank") || name_str.contains("sesterix")) &&
                (name_str.ends_with(".msi") || name_str.ends_with(".msi.partial"));
            if is_omnibank_msi && entry.path().is_file() {
                eprintln!("[cleanup] Suppression MSI résidu: {:?}", entry.path());
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    // 3. Cache WiX dans %LOCALAPPDATA%\Temp (uniquement fichiers Sesterix ou OmniBank)
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let wix_temp = PathBuf::from(&local_app_data).join("Temp");
        if let Ok(entries) = std::fs::read_dir(&wix_temp) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy().to_lowercase();
                if (name_str.contains("omnibank") || name_str.contains("sesterix")) && entry.path().is_file() {
                    eprintln!("[cleanup] Suppression cache LOCALAPPDATA\\Temp: {:?}", entry.path());
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }

    // 4. Dossiers de téléchargement de l'updater dans %TEMP%. Un dossier récent peut servir à une
    //    mise à jour en cours : il attend le lancement suivant.
    if let Ok(entries) = std::fs::read_dir(&temp_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !is_updater_dir_name(&entry.file_name().to_string_lossy()) || !path.is_dir() {
                continue;
            }
            let old_enough = entry.metadata().and_then(|m| m.modified()).ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age >= UPDATER_DIR_MIN_AGE);
            if old_enough {
                eprintln!("[cleanup] Suppression dossier de mise à jour: {:?}", path);
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }

    eprintln!("[cleanup] Nettoyage post-MAJ terminé.");
}

const UPDATER_DIR_MIN_AGE: Duration = Duration::from_secs(3600);

/// Nom d'un dossier de téléchargement de tauri-plugin-updater : `Sesterix-<version>-updater-<suffixe>`
/// (`OmniBank-…` pour les mises à jour lancées depuis une version d'avant le changement de nom).
fn is_updater_dir_name(name: &str) -> bool {
    name.strip_prefix("Sesterix-")
        .or_else(|| name.strip_prefix("OmniBank-"))
        .and_then(|rest| rest.split_once("-updater-"))
        .is_some_and(|(version, suffix)| {
            !suffix.is_empty() && version.starts_with(|c: char| c.is_ascii_digit())
        })
}

#[cfg(test)]
mod tests {
    use super::is_updater_dir_name;

    #[test]
    fn only_updater_download_folders_match() {
        assert!(is_updater_dir_name("OmniBank-1.1.8-updater-wipZRw"));
        assert!(is_updater_dir_name("OmniBank-1.4.1-updater-a"));
        assert!(is_updater_dir_name("Sesterix-1.17.0-updater-xYz12"));
        assert!(!is_updater_dir_name("Sesterix-1.17.0"));
        assert!(!is_updater_dir_name("OmniBank-1.1.8-updater-"));
        assert!(!is_updater_dir_name("OmniBank-updater-abc"));
        assert!(!is_updater_dir_name("OmniBank-1.1.8"));
        assert!(!is_updater_dir_name("omnibank_test_data_1"));
        assert!(!is_updater_dir_name("Autre-1.1.8-updater-abc"));
    }
}


#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.config().version.clone().unwrap_or_else(|| "?".into())
}

/// Avant de quitter : si une synchro bancaire écrit encore, on lui laisse le temps de finir.
fn wait_for_bank_sync_commit() {
    if let Ok(resp) = reqwest::blocking::get("http://127.0.0.1:8434/api/bank-sync/active-sync-status") {
        if resp.status().is_success() {
            if let Ok(json) = resp.json::<serde_json::Value>() {
                if json.get("is_syncing").and_then(|v| v.as_bool()).unwrap_or(false) {
                    println!("[Tauri] Active bank sync in progress during quit, awaiting safe commit...");
                    std::thread::sleep(Duration::from_millis(1500));
                }
            }
        }
    }
}

/// Journal du moteur : %APPDATA%\Sesterix\logs\sidecar.log (%APPDATA%\OmniBank\logs\ pour les installations d'avant le renommage).
fn sidecar_log_path() -> PathBuf {
    let log_dir = app_dirs::roaming_app_dir().join("logs");
    let _ = std::fs::create_dir_all(&log_dir);
    log_dir.join("sidecar.log")
}

/// Démarre le moteur (au lancement, et pour le relancer après une mise à jour qui a échoué).
/// `fresh_log` : repartir d'un journal vide (lancement) ou y ajouter la suite (relance).
fn spawn_sidecar(app: &tauri::AppHandle, fresh_log: bool) -> std::io::Result<()> {
    use std::process::Stdio;
    let resource_dir = app.path().resource_dir().map_err(std::io::Error::other)?;
    let exe_path = resource_dir.join("resources").join(app_dirs::ENGINE_DIR).join(app_dirs::ENGINE_EXE);

    let mut child = std::process::Command::new(exe_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .spawn()?;

    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    if let Some(state) = app.try_state::<SidecarState>() {
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }
        if let Ok(mut guard) = state.pid.lock() {
            *guard = Some(pid);
        }
    } else {
        app.manage(SidecarState {
            child: Mutex::new(Some(child)),
            pid: Mutex::new(Some(pid)),
        });
    }

    // Log sidecar output in background threads and write to sidecar.log
    let log_file_path = sidecar_log_path();
    let log_path_clone1 = log_file_path.clone();
    let log_path_clone2 = log_file_path;

    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader, Write};
        let mut options = std::fs::OpenOptions::new();
        options.create(true);
        if fresh_log {
            options.write(true).truncate(true);
        } else {
            options.append(true);
        }
        let mut file = options.open(&log_path_clone1).ok();
        if let Some(out) = stdout {
            let reader = BufReader::new(out);
            for line in reader.lines() {
                if let Ok(l) = line {
                    println!("[sidecar:out] {}", l);
                    if let Some(ref mut f) = file {
                        let _ = writeln!(f, "[out] {}", l);
                        let _ = f.flush();
                    }
                }
            }
        }
    });
    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader, Write};
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path_clone2)
            .ok();
        if let Some(err) = stderr {
            let reader = BufReader::new(err);
            for line in reader.lines() {
                if let Ok(l) = line {
                    eprintln!("[sidecar:err] {}", l);
                    if let Some(ref mut f) = file {
                        let _ = writeln!(f, "[err] {}", l);
                        let _ = f.flush();
                    }
                }
            }
        }
    });
    Ok(())
}

/// Arrête le moteur juste avant l'installation d'une mise à jour déjà vérifiée.
fn stop_sidecar_for_update(app: &tauri::AppHandle) {
    println!("[updater] Paquet vérifié, arrêt du moteur avant l'installation...");
    if let Some(state) = app.try_state::<SidecarState>() {
        kill_sidecar(&state);
    }
    app_dirs::kill_engines();
    std::thread::sleep(Duration::from_millis(500));
}

/// Relance le moteur après une installation qui a échoué, puis recharge la fenêtre quand il répond.
/// Appels bloquants : à lancer dans un thread à part, jamais dans le runtime async.
fn restart_sidecar(app: &tauri::AppHandle) {
    eprintln!("[updater] Relance du moteur après l'échec de la mise à jour...");
    app_dirs::kill_engines();
    std::thread::sleep(Duration::from_millis(300));
    if let Err(e) = spawn_sidecar(app, false) {
        eprintln!("[updater] Impossible de relancer le moteur : {}", e);
        return;
    }
    for _ in 0..75 {
        if let Ok(resp) = reqwest::blocking::get("http://127.0.0.1:8434/api/health") {
            if resp.status().is_success() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.navigate("http://127.0.0.1:8434".parse().unwrap());
                }
                eprintln!("[updater] Moteur relancé.");
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    eprintln!("[updater] Le moteur relancé ne répond pas après 15 s.");
}

fn reset_window_title(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("document.title = 'Sesterix';");
    }
}

fn main() {
    let start_hidden = std::env::args().any(|arg| arg == tray::START_HIDDEN_ARG);

    tauri::Builder::default()
        // En premier : un deuxième lancement (double-clic, démarrage avec Windows) remet la fenêtre devant
        // au lieu de démarrer une autre copie, qui couperait le moteur de la première.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        // La visibilité n'est pas restaurée : une fenêtre cachée près de l'horloge au moment de quitter
        // doit quand même s'ouvrir au lancement suivant.
        .plugin(tauri_plugin_window_state::Builder::new()
            .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::VISIBLE)
            .build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![tray::START_HIDDEN_ARG]),
        ))
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            tray::set_ui_language,
            tray::autostart_status,
            tray::autostart_set,
            windows_hello::hello_status,
            windows_hello::hello_enable,
            windows_hello::hello_unlock,
            windows_hello::hello_disable,
            report_mail::report_mail,
        ])

        .setup(move |app| {
            // Fenêtre créée ici (« create »: false dans tauri.conf.json) : une installation venue d'OmniBank
            // garde la mémoire de son écran rangée sous l'ancien identifiant.
            if let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() {
                let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
                if let Some(dir) = app_dirs::legacy_webview_dir() {
                    builder = builder.data_directory(dir);
                }
                builder.build()?;
            }
            tray::build(app)?;
            tray::refresh_autostart(app.handle());
            if !start_hidden {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                }
            }

            // Nettoyage silencieux des résidus de mises à jour précédentes (thread background)
            std::thread::spawn(cleanup_old_update_artifacts);

            // Kill any orphan engine from previous session/update (current and pre-rename names)
            app_dirs::kill_engines();
            std::thread::sleep(Duration::from_millis(100));

            // Spawn the FastAPI sidecar

            
            /* OLD WAY (ONEFILE)
            let sidecar_command = app.shell().sidecar("omnibank-api")
                .expect("Failed to create sidecar command");

            let (mut rx, child) = sidecar_command.spawn()
                .expect("Failed to spawn sidecar");

            // Get the OS PID for fallback cleanup
            let pid = child.pid();

            // Store both the child handle and PID
            app.manage(SidecarState {
                child: Mutex::new(Some(child)),
                pid: Mutex::new(Some(pid)),
            });

            // Log sidecar output in a background task
            tauri::async_runtime::spawn(async move {
                use tauri_plugin_shell::process::CommandEvent;
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(line) => {
                            println!("[sidecar:out] {}", String::from_utf8_lossy(&line));
                        }
                        CommandEvent::Stderr(line) => {
                            eprintln!("[sidecar:err] {}", String::from_utf8_lossy(&line));
                        }
                        CommandEvent::Terminated(payload) => {
                            eprintln!("[sidecar] terminated: {:?}", payload);
                            break;
                        }
                        _ => {}
                    }
                }
            });
            */
            
            // NEW WAY (ONEDIR)
            // Ancien dossier du moteur (omnibank-api, et son doublon imbriqué d'avant la v1.0.87) :
            // l'installeur ne retire pas toujours ces résidus après une mise à jour.
            let resource_dir = app.path().resource_dir().expect("Failed to get resource dir");
            let legacy_engine_dir = resource_dir.join("resources").join("omnibank-api");
            if legacy_engine_dir.is_dir() {
                eprintln!("[cleanup] Suppression de l'ancien moteur: {:?}", legacy_engine_dir);
                let _ = std::fs::remove_dir_all(&legacy_engine_dir);
            }

            spawn_sidecar(app.handle(), true).expect("Failed to spawn sidecar from resources");
            let log_file_path = sidecar_log_path();

            // Wait for the API server to become ready before showing the window
            let app_handle = app.handle().clone();
            let log_path_for_health = log_file_path.clone();

            std::thread::spawn(move || {
                for _ in 0..75 {
                    if let Ok(resp) = reqwest::blocking::get("http://127.0.0.1:8434/api/health") {
                        if resp.status().is_success() {
                            // Server is ready — reload page (clears the ERR_CONNECTION_REFUSED) then show
                            if let Some(window) = app_handle.get_webview_window("main") {
                                let _ = window.navigate("http://127.0.0.1:8434".parse().unwrap());
                                // Wait for WebView to fully load the page (including CDN scripts)
                                std::thread::sleep(Duration::from_millis(2000));
                                // Inject error logger & force UI reveal as safety net
                                let _ = window.eval(r#"
                                    window.addEventListener('error', function(e) {
                                        console.error('[Tauri:error]', e.message, e.filename, e.lineno);
                                        var c = document.querySelector('.app-container');
                                        if (c) c.style.opacity = '1';
                                    });
                                    setTimeout(function() {
                                        var c = document.querySelector('.app-container');
                                        if (c && c.style.opacity !== '1') {
                                            console.warn('[Tauri:safety] Force-revealing UI after 5s');
                                            c.style.opacity = '1';
                                        }
                                        if (window.hideAppInitLoader) {
                                            window.hideAppInitLoader();
                                        } else {
                                            var l = document.getElementById('appInitLoader');
                                            if (l) l.style.display = 'none';
                                        }
                                    }, 5000);
                                "#);
                                if !start_hidden {
                                    let _ = window.show();
                                }
                            }
                            // Check for updates after a short delay, then once a day
                            let update_handle = app_handle.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_secs(3));
                                tray::spawn_update_check(&update_handle);
                                tray::start_daily_update_checks(&update_handle);
                            });
                            return;
                        }
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }

                eprintln!("Warning: sidecar health check timed out after 15s");
                let log_str = log_path_for_health.to_string_lossy().to_string();
                let escaped_log = log_str.replace('\\', "\\\\");

                // Check if child process has exited (crashed)
                let is_dead = if let Some(state) = app_handle.try_state::<SidecarState>() {
                    if let Ok(mut guard) = state.child.lock() {
                        if let Some(ref mut child) = *guard {
                            child.try_wait().ok().flatten().is_some()
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                } else {
                    false
                };

                let err_detail = if is_dead {
                    "Le moteur local s'est arr\u{00ea}t\u{00e9} de mani\u{00e8}re inattendue (crash)."
                } else {
                    "Le moteur local ne r\u{00e9}pond pas apr\u{00e8}s 15 secondes d'attente."
                };

                // Trigger fallback error view with download link on loading.html
                if let Some(window) = app_handle.get_webview_window("main") {
                    let eval_code = format!(
                        "if (window.showStartupError) {{ window.showStartupError('{}', '{}'); }}",
                        err_detail,
                        escaped_log
                    );
                    let _ = window.eval(&eval_code);
                    let _ = window.show();
                }

                // Also display a native error dialog
                let dialog_app = app_handle.clone();
                let dialog_msg = format!(
                    "Échec du démarrage du moteur local Sesterix.\n\n{}\n\nJournal d'erreurs :\n{}\n\nUne version antérieure peut être téléchargée depuis les Releases GitHub (désinstallez simplement la version actuelle au préalable).",
                    err_detail,
                    log_str
                );
                std::thread::spawn(move || {
                    dialog_app.dialog()
                        .message(&dialog_msg)
                        .title("Sesterix — Échec de démarrage")
                        .kind(MessageDialogKind::Error)
                        .buttons(MessageDialogButtons::Ok)
                        .blocking_show();
                });
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Fermer la fenêtre garde Sesterix près de l'horloge ; « Quitter Sesterix » l'arrête vraiment.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                tray::hide_main(window);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Sesterix")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // Guaranteed to fire on app exit — kill the sidecar
                if let Some(state) = app_handle.try_state::<SidecarState>() {
                    kill_sidecar(&state);
                }
            }
        });
}

async fn check_for_updates(app: tauri::AppHandle) {
    use tauri_plugin_updater::UpdaterExt;

    let updater = match app.updater() {
        Ok(u) => u,
        Err(e) => {
            eprintln!("[updater] Failed to get updater: {}", e);
            return;
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            println!("[updater] Update available: v{}", update.version);
            let version = update.version.clone();
            if !tray::window_visible(&app) {
                // Pas de fenêtre de question en pleine nuit derrière une fenêtre cachée.
                tray::announce_hidden_update(&app, &version);
                return;
            }

            // Ask user via native dialog (must run on a separate thread, NOT tokio worker)
            let msg = format!(
                "Une mise a jour est disponible (v{}).\n\nVoulez-vous l'installer maintenant ?\n\nL'application va redemarrer automatiquement.",
                version
            );

            let app_for_dialog = app.clone();
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let accepted = app_for_dialog.dialog()
                    .message(&msg)
                    .title("Mise a jour Sesterix")
                    .kind(MessageDialogKind::Info)
                    .buttons(MessageDialogButtons::OkCancel)
                    .blocking_show();
                let _ = tx.send(accepted);
            });
            let user_accepted = rx.recv().unwrap_or(false);

            if user_accepted {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval(
                        "document.title = 'Sesterix — Téléchargement de la mise à jour...';"
                    );
                }

                println!("[updater] Downloading update v{}...", version);

                let mut downloaded: u64 = 0;
                let on_chunk = move |chunk_len: usize, total: Option<u64>| {
                    downloaded += chunk_len as u64;
                    if let Some(t) = total {
                        let pct = (downloaded as f64 / t as f64 * 100.0) as u32;
                        if pct % 10 == 0 {
                            println!("[updater] Download progress: {}%", pct);
                        }
                    }
                };
                // download() vérifie la signature avant de rendre le paquet : le moteur n'est arrêté
                // qu'après, et relancé si l'installation échoue (update_flow.rs).
                let update_ref = &update;
                let app_for_restart = app.clone();
                let update_result = update_flow::run_update(
                    move || async move {
                        update_ref.download(on_chunk, || {}).await.map_err(|e| e.to_string())
                    },
                    || stop_sidecar_for_update(&app),
                    |bytes| update_ref.install(bytes).map_err(|e| e.to_string()),
                    move || {
                        std::thread::spawn(move || restart_sidecar(&app_for_restart));
                    },
                ).await;

                match update_result {
                    Ok(()) => {
                        println!("[updater] Update installed, restarting...");
                        let app2 = app.clone();
                        let handle = std::thread::spawn(move || {
                            app2.dialog()
                                .message("Mise a jour installee ! L'application va redemarrer.")
                                .title("Sesterix")
                                .kind(MessageDialogKind::Info)
                                .buttons(MessageDialogButtons::Ok)
                                .blocking_show();
                        });
                        let _ = handle.join();
                        app.restart();
                    }
                    Err(e) => {
                        eprintln!("[updater] Update failed: {:?}", e);
                        reset_window_title(&app);
                        let app2 = app.clone();
                        let err_msg = format!("Echec de la mise a jour :\n{}", e);
                        let handle = std::thread::spawn(move || {
                            app2.dialog()
                                .message(&err_msg)
                                .title("Erreur de mise a jour")
                                .kind(MessageDialogKind::Error)
                                .blocking_show();
                        });
                        let _ = handle.join();
                        reset_window_title(&app);
                    }
                }
            }
        }
        Ok(None) => {
            println!("[updater] No update available, app is up to date.");
        }
        Err(e) => {
            eprintln!("[updater] Error checking for updates: {}", e);
        }
    }
}
