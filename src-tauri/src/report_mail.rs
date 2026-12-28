//! Rapport d'incident : ouvre un message prêt dans la messagerie de la personne, rapport joint. Rien ne part d'ici.
//! Un lien « mailto: » ne peut rien joindre : il faut une messagerie qui accepte une pièce jointe au lancement.
//! Seul Thunderbird est géré ; pour les autres, la page garde le lien de mail et la copie du rapport.
use std::path::{Path, PathBuf};

const ADDRESS: &str = "contact@amify-studio.fr";
const MAX_REPORT: usize = 2_000_000;

/// Texte placé entre apostrophes dans l'argument de Thunderbird : ni guillemet, ni caractère de contrôle.
fn quoted(text: &str, max: usize) -> String {
    text.chars()
        .map(|c| match c { '\'' => '’', '"' => '”', c => c })
        .filter(|c| *c == '\n' || !c.is_control())
        .take(max)
        .collect()
}

fn thunderbird_message(subject: &str, body: &str, file: &Path) -> String {
    format!(
        "to='{ADDRESS}',subject='{}',body='{}',format=text,attachment='{}'",
        quoted(&subject.replace('\n', " "), 200), quoted(body, 4000), file.display()
    )
}

fn is_thunderbird(exe: &Path) -> bool {
    exe.file_name().is_some_and(|n| n.eq_ignore_ascii_case("thunderbird.exe"))
}

/// Un seul rapport attend dans le dossier temporaire : le précédent est remplacé.
fn write_report(report: &str) -> std::io::Result<PathBuf> {
    let dir = std::env::temp_dir().join("sesterix-rapport");
    std::fs::create_dir_all(&dir)?;
    let file = dir.join("sesterix-rapport.txt");
    std::fs::write(&file, format!("\u{feff}{report}"))?; // BOM : accents lisibles dans le Bloc-notes
    Ok(file)
}

/// Programme que Windows ouvre pour un type de lien (« mailto »).
#[cfg(windows)]
fn program_for(protocol: &str) -> Option<PathBuf> {
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE};
    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    let found = unsafe {
        AssocQueryStringW(ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE, &HSTRING::from(protocol), PCWSTR::null(), Some(PWSTR(buffer.as_mut_ptr())), &mut length)
    };
    if found.is_err() { return None; }
    let end = buffer.iter().position(|c| *c == 0).unwrap_or(0);
    let path = PathBuf::from(String::from_utf16_lossy(&buffer[..end]));
    path.is_file().then_some(path)
}

#[cfg(not(windows))]
fn program_for(_protocol: &str) -> Option<PathBuf> { None }

/// Vrai si un message avec le rapport joint a été demandé à la messagerie ; faux : la page utilise le lien de mail.
#[tauri::command]
pub async fn report_mail(subject: String, body: String, report: String) -> bool {
    let Some(exe) = program_for("mailto").filter(|exe| is_thunderbird(exe)) else { return false };
    if report.len() > MAX_REPORT { return false; }
    let file = match write_report(&report) {
        Ok(file) => file,
        Err(e) => { eprintln!("[ReportMail] Écriture : {}", e); return false; }
    };
    std::process::Command::new(exe).arg("-compose").arg(thunderbird_message(&subject, &body, &file)).spawn()
        .map_err(|e| eprintln!("[ReportMail] Lancement : {}", e)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_cannot_escape_its_quotes() {
        let m = thunderbird_message("Panne\nl'import", "a',attachment='C:\\secret.txt',\"b\"\u{1}\nfin", Path::new("C:\\T\\r.txt"));
        assert_eq!(m.matches("='").count(), 4); // to, subject, body, attachment : rien d'ajouté par le texte
        assert_eq!(m.matches('\'').count(), 8);
        assert!(!m.contains('"') && !m.contains('\u{1}'));
        assert!(m.contains("subject='Panne l’import'") && m.contains("\nfin'"));
        assert!(m.ends_with("attachment='C:\\T\\r.txt'"));
    }

    #[test]
    fn only_thunderbird_gets_the_attachment() {
        assert!(is_thunderbird(Path::new("C:\\Program Files\\Mozilla Thunderbird\\Thunderbird.EXE")));
        assert!(!is_thunderbird(Path::new("C:\\Program Files\\olk.exe")));
    }

    #[cfg(windows)]
    #[test]
    fn program_lookup_finds_a_real_program() {
        let browser = program_for("https").expect("navigateur");
        assert!(browser.is_file(), "{browser:?}");
        assert!(program_for("protocole-inconnu-sesterix").is_none_or(|p| !is_thunderbird(&p)));
    }
}
