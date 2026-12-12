//! Keeps the host process awake and unthrottled while a video export session is running.
//!
//! - **macOS**: Acquires an `NSProcessInfo` App Nap activity assertion (`NSActivityUserInitiated |
//!   NSActivityLatencyCritical`) so macOS does not deprioritize the host or WebKit helper
//!   processes while the window is unfocused or occluded.
//! - **Windows**: Holds `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` while at
//!   least one export session is active so the machine does not sleep mid-export.
//! - **Other platforms**: No-op guard (Android uses Web Screen Wake Lock on the frontend).

#[cfg(target_os = "macos")]
mod imp {
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2_foundation::{NSActivityOptions, NSObjectProtocol, NSProcessInfo, NSString};

    struct SendActivityToken(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    // SAFETY: Apple's NSProcessInfo documentation guarantees the token returned by
    // `beginActivityWithOptions:reason:` is thread-safe and may be passed to `endActivity:` from
    // any thread.
    unsafe impl Send for SendActivityToken {}

    pub struct ExportActivityGuard {
        token: Option<SendActivityToken>,
    }

    impl ExportActivityGuard {
        pub fn acquire(reason: &str) -> Self {
            let options = NSActivityOptions::UserInitiated | NSActivityOptions::LatencyCritical;
            let ns_reason = NSString::from_str(reason);
            let token = NSProcessInfo::processInfo()
                .beginActivityWithOptions_reason(options, &ns_reason);
            Self {
                token: Some(SendActivityToken(token)),
            }
        }
    }

    impl Drop for ExportActivityGuard {
        fn drop(&mut self) {
            if let Some(SendActivityToken(token)) = self.token.take() {
                unsafe {
                    NSProcessInfo::processInfo().endActivity(&token);
                }
            }
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

    static ACTIVE_EXPORTS: AtomicUsize = AtomicUsize::new(0);

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }

    pub struct ExportActivityGuard {
        active: bool,
    }

    impl ExportActivityGuard {
        pub fn acquire(_reason: &str) -> Self {
            if ACTIVE_EXPORTS.fetch_add(1, Ordering::SeqCst) == 0 {
                unsafe {
                    SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
                }
            }
            Self { active: true }
        }
    }

    impl Drop for ExportActivityGuard {
        fn drop(&mut self) {
            if self.active {
                self.active = false;
                if ACTIVE_EXPORTS.fetch_sub(1, Ordering::SeqCst) == 1 {
                    unsafe {
                        SetThreadExecutionState(ES_CONTINUOUS);
                    }
                }
            }
        }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod imp {
    pub struct ExportActivityGuard;

    impl ExportActivityGuard {
        pub fn acquire(_reason: &str) -> Self {
            Self
        }
    }
}

pub(super) use imp::ExportActivityGuard;
