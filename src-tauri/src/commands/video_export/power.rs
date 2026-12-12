//! Keeps the host process awake and unthrottled while a video export session is running.
//!
//! - **macOS**: Acquires an `NSProcessInfo` App Nap activity assertion (`NSActivityUserInitiated |
//!   NSActivityLatencyCritical`) so macOS does not deprioritize the host or WebKit helper
//!   processes while the window is unfocused or occluded.
//! - **Windows**: Creates a process-wide kernel power request (`PowerCreateRequest` /
//!   `PowerSetRequest(PowerRequestSystemRequired)`) so sleep prevention survives across Tokio
//!   blocking worker threads until the guard is dropped.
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
    use std::ffi::c_void;

    const POWER_REQUEST_CONTEXT_VERSION: u32 = 0;
    const POWER_REQUEST_CONTEXT_SIMPLE_STRING: u32 = 0x0000_0001;
    const POWER_REQUEST_SYSTEM_REQUIRED: i32 = 1;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct DetailedReason {
        localized_reason_module: *mut c_void,
        localized_reason_id: u32,
        reason_string_count: u32,
        reason_strings: *mut *mut u16,
    }

    #[repr(C)]
    union ReasonUnion {
        detailed: DetailedReason,
        simple_reason_string: *const u16,
    }

    #[repr(C)]
    struct ReasonContext {
        version: u32,
        flags: u32,
        reason: ReasonUnion,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn PowerCreateRequest(context: *const ReasonContext) -> *mut c_void;
        fn PowerSetRequest(power_request: *mut c_void, request_type: i32) -> i32;
        fn PowerClearRequest(power_request: *mut c_void, request_type: i32) -> i32;
        fn CloseHandle(object: *mut c_void) -> i32;
    }

    struct SendPowerHandle(*mut c_void);

    // SAFETY: Windows kernel power request handles are process-wide OS objects that can be
    // cleared and closed safely from any thread.
    unsafe impl Send for SendPowerHandle {}

    pub struct ExportActivityGuard {
        handle: Option<SendPowerHandle>,
    }

    impl ExportActivityGuard {
        pub fn acquire(reason: &str) -> Self {
            let mut wide: Vec<u16> = reason.encode_utf16().collect();
            wide.push(0);
            let context = ReasonContext {
                version: POWER_REQUEST_CONTEXT_VERSION,
                flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                reason: ReasonUnion {
                    simple_reason_string: wide.as_ptr(),
                },
            };
            let handle = unsafe { PowerCreateRequest(&context) };
            if handle.is_null() || handle == INVALID_HANDLE_VALUE {
                return Self { handle: None };
            }
            let ok = unsafe { PowerSetRequest(handle, POWER_REQUEST_SYSTEM_REQUIRED) };
            if ok == 0 {
                unsafe {
                    CloseHandle(handle);
                }
                return Self { handle: None };
            }
            Self {
                handle: Some(SendPowerHandle(handle)),
            }
        }
    }

    impl Drop for ExportActivityGuard {
        fn drop(&mut self) {
            if let Some(SendPowerHandle(handle)) = self.handle.take() {
                unsafe {
                    PowerClearRequest(handle, POWER_REQUEST_SYSTEM_REQUIRED);
                    CloseHandle(handle);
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
