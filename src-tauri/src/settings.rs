use crate::error::AppError;
use crate::paths::{self, atomic_write};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const SNAP_CORNERS: [&str; 4] = ["tl", "tr", "bl", "br"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WidgetSettings {
    pub visible: bool,
    pub pinned: bool,
    pub mini: bool,
    pub cat: bool,
    pub jarvis: bool,
    pub voice: bool,
    pub inactivity: bool,
    pub skip_taskbar: bool,
    pub transparent: bool,
    pub snap_corner: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: f64,
    pub height: f64,
}

impl Default for WidgetSettings {
    fn default() -> Self {
        Self {
            visible: true,
            pinned: true,
            mini: false,
            cat: false,
            jarvis: false,
            voice: true,
            inactivity: true,
            skip_taskbar: true,
            transparent: true,
            snap_corner: None,
            x: None,
            y: None,
            width: 320.0,
            height: 420.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct WindowSettings {
    pub width: f64,
    pub height: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
}

impl Default for WindowSettings {
    fn default() -> Self {
        Self {
            width: 1240.0,
            height: 820.0,
            x: None,
            y: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub toast_seconds:u32,
    pub theme: String,
    pub sidebar_collapsed: bool,
    pub close_to_tray: bool,
    /// 0 = any one task, otherwise 50, 75 or 100 (percent).
    pub streak_threshold: u8,
    pub zero_task_day_breaks: bool,
    pub freeze_days_per_month: u32,
    pub widget: WidgetSettings,
    pub window: WindowSettings,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_old_folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub migration_notice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_auto_backup_date: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            toast_seconds: 20,
            theme: "light".into(),
            sidebar_collapsed: false,
            close_to_tray: true,
            streak_threshold: 100,
            zero_task_day_breaks: false,
            freeze_days_per_month: 0,
            widget: WidgetSettings::default(),
            window: WindowSettings::default(),
            pending_old_folder: None,
            migration_notice: None,
            last_auto_backup_date: None,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SettingsPatch {
    pub toast_seconds:Option<u32>,
    pub theme: Option<String>,
    pub sidebar_collapsed: Option<bool>,
    pub close_to_tray: Option<bool>,
    pub streak_threshold: Option<u8>,
    pub zero_task_day_breaks: Option<bool>,
    pub freeze_days_per_month: Option<u32>,
    pub widget_visible: Option<bool>,
    pub widget_pinned: Option<bool>,
    pub widget_cat: Option<bool>,
    pub widget_jarvis: Option<bool>,
    pub widget_voice: Option<bool>,
    pub widget_inactivity: Option<bool>,
    pub widget_skip_taskbar: Option<bool>,
    pub widget_transparent: Option<bool>,
    /// "none" clears the always-snap corner; otherwise tl, tr, bl or br.
    pub widget_snap_corner: Option<String>,
}

fn clean_coordinate(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite())
}

impl Settings {
    pub fn normalize(&mut self) {
        self.toast_seconds=self.toast_seconds.clamp(5,120);
        self.theme = self.theme.trim().to_lowercase();
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") {
            self.theme = "light".into();
        }
        if ![0, 50, 75, 100].contains(&self.streak_threshold) {
            self.streak_threshold = 100;
        }
        self.freeze_days_per_month = self.freeze_days_per_month.min(31);
        if self.widget.jarvis {
            self.widget.cat = false;
        }
        self.widget.snap_corner = self
            .widget
            .snap_corner
            .take()
            .map(|c| c.to_lowercase())
            .filter(|c| SNAP_CORNERS.contains(&c.as_str()));
        self.widget.width = if self.widget.width.is_finite() {
            self.widget.width.clamp(220.0, 480.0)
        } else {
            320.0
        };
        self.widget.height = if self.widget.height.is_finite() {
            self.widget.height.clamp(120.0, 700.0)
        } else {
            420.0
        };
        self.widget.x = clean_coordinate(self.widget.x);
        self.widget.y = clean_coordinate(self.widget.y);
        self.window.width = if self.window.width.is_finite() {
            self.window.width.clamp(900.0, 4000.0)
        } else {
            1240.0
        };
        self.window.height = if self.window.height.is_finite() {
            self.window.height.clamp(620.0, 3000.0)
        } else {
            820.0
        };
        self.window.x = clean_coordinate(self.window.x);
        self.window.y = clean_coordinate(self.window.y);
    }

    pub fn apply_patch(&mut self, patch: SettingsPatch) -> Result<(), AppError> {
        if let Some(v)=patch.toast_seconds {self.toast_seconds=v.clamp(5,120);}
        if let Some(theme) = patch.theme {
            let theme = theme.trim().to_lowercase();
            if !matches!(theme.as_str(), "light" | "dark" | "system") {
                return Err(AppError::validation("Theme must be Light, Dark or System."));
            }
            self.theme = theme;
        }
        if let Some(value) = patch.sidebar_collapsed {
            self.sidebar_collapsed = value;
        }
        if let Some(value) = patch.close_to_tray {
            self.close_to_tray = value;
        }
        if let Some(value) = patch.streak_threshold {
            if ![0, 50, 75, 100].contains(&value) {
                return Err(AppError::validation(
                    "Streak threshold must be any one task, 50%, 75% or 100%.",
                ));
            }
            self.streak_threshold = value;
        }
        if let Some(value) = patch.zero_task_day_breaks {
            self.zero_task_day_breaks = value;
        }
        if let Some(value) = patch.freeze_days_per_month {
            if value > 31 {
                return Err(AppError::validation(
                    "Freeze days per month must be between 0 and 31.",
                ));
            }
            self.freeze_days_per_month = value;
        }
        if let Some(value) = patch.widget_visible {
            self.widget.visible = value;
        }
        if let Some(value) = patch.widget_pinned {
            self.widget.pinned = value;
        }
        if let Some(value) = patch.widget_skip_taskbar {
            self.widget.skip_taskbar = value;
        }
        if let Some(value) = patch.widget_cat {
            self.widget.cat = value;
            if value {
                self.widget.jarvis = false;
            }
        }
        if let Some(value) = patch.widget_jarvis {
            self.widget.jarvis = value;
        }
        if let Some(value) = patch.widget_voice {
            self.widget.voice = value;
        }
        if let Some(value) = patch.widget_inactivity {
            self.widget.inactivity = value;
        }
        if let Some(value) = patch.widget_transparent {
            self.widget.transparent = value;
        }
        if let Some(value) = patch.widget_snap_corner {
            let corner = value.trim().to_lowercase();
            if corner.is_empty() || corner == "none" {
                self.widget.snap_corner = None;
            } else if SNAP_CORNERS.contains(&corner.as_str()) {
                self.widget.snap_corner = Some(corner);
            } else {
                return Err(AppError::validation(
                    "Snap corner must be none, tl, tr, bl or br.",
                ));
            }
        }
        self.normalize();
        Ok(())
    }

    /// Loads settings.json. A corrupt file is preserved inside the data folder as
    /// settings.invalid-<timestamp>.json rather than silently discarded.
    pub fn load(root: &Path) -> Self {
        let path = paths::settings_path(root);
        let Ok(text) = fs::read_to_string(&path) else {
            return Self::default();
        };
        match serde_json::from_str::<Settings>(&text) {
            Ok(mut settings) => {
                settings.normalize();
                settings
            }
            Err(error) => {
                let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
                let backup = root.join(format!("settings.invalid-{stamp}.json"));
                let _ = fs::rename(&path, &backup);
                crate::logger::warn(format!(
                    "settings.json could not be parsed ({error}); preserved as {}",
                    backup.display()
                ));
                Self::default()
            }
        }
    }

    pub fn save(&self, root: &Path) -> Result<(), AppError> {
        let mut normalized = self.clone();
        normalized.normalize();
        let mut bytes = serde_json::to_vec_pretty(&normalized)?;
        bytes.push(b'\n');
        atomic_write(&paths::settings_path(root), &bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_light_and_safe() {
        let settings = Settings::default();
        assert_eq!(settings.theme, "light");
        assert_eq!(settings.streak_threshold, 100);
        assert!(!settings.zero_task_day_breaks);
        assert_eq!(settings.freeze_days_per_month, 0);
        assert!(settings.close_to_tray);
        assert!(settings.widget.pinned);
        assert_eq!(settings.widget.width, 320.0);
        assert_eq!(settings.widget.height, 420.0);
    }

    #[test]
    fn cat_mode_is_optional_and_survives_restarts() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut settings: Settings = serde_json::from_str(r#"{"widget":{"mini":true}}"#).expect("old settings");
        assert!(!settings.widget.cat);
        for enabled in [true, false] {
            let patch = serde_json::from_value(serde_json::json!({"widgetCat": enabled})).expect("patch");
            settings.apply_patch(patch).expect("valid patch");
            settings.save(temp.path()).expect("save");
            settings = Settings::load(temp.path());
            assert_eq!(settings.widget.cat, enabled);
            assert!(settings.widget.mini);
        }
    }

    #[test]
    fn save_and_load_roundtrip() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut settings = Settings {
            theme: "dark".into(),
            ..Settings::default()
        };
        settings.widget.x = Some(120.0);
        settings.widget.snap_corner = Some("tl".into());
        settings.save(temp.path()).expect("save");
        let loaded = Settings::load(temp.path());
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.widget.x, Some(120.0));
        assert_eq!(loaded.widget.snap_corner.as_deref(), Some("tl"));
    }

    #[test]
    fn patch_validates_and_clears_snap_corner() {
        let mut settings = Settings::default();
        settings
            .apply_patch(SettingsPatch {
                widget_snap_corner: Some("tr".into()),
                streak_threshold: Some(75),
                freeze_days_per_month: Some(3),
                ..Default::default()
            })
            .expect("valid patch");
        assert_eq!(settings.widget.snap_corner.as_deref(), Some("tr"));
        assert_eq!(settings.streak_threshold, 75);
        assert_eq!(settings.freeze_days_per_month, 3);
        settings
            .apply_patch(SettingsPatch {
                widget_snap_corner: Some("none".into()),
                ..Default::default()
            })
            .expect("clear corner");
        assert_eq!(settings.widget.snap_corner, None);
        assert!(settings
            .apply_patch(SettingsPatch {
                widget_snap_corner: Some("middle".into()),
                ..Default::default()
            })
            .is_err());
    }

    #[test]
    fn corrupt_settings_are_preserved_and_defaults_returned() {
        let temp = tempfile::tempdir().expect("tempdir");
        fs::write(temp.path().join("settings.json"), "{ broken").expect("write");
        let loaded = Settings::load(temp.path());
        assert_eq!(loaded, Settings::default());
        assert!(!temp.path().join("settings.json").exists());
        let preserved: Vec<_> = fs::read_dir(temp.path())
            .expect("read dir")
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("settings.invalid-")
            })
            .collect();
        assert_eq!(preserved.len(), 1);
    }

    #[test]
    fn normalize_clamps_out_of_range_sizes() {
        let mut settings = Settings::default();
        settings.widget.width = 10.0;
        settings.widget.height = 9000.0;
        settings.streak_threshold = 33;
        settings.normalize();
        assert_eq!(settings.widget.width, 220.0);
        assert_eq!(settings.widget.height, 700.0);
        assert_eq!(settings.streak_threshold, 100);
    }
}
