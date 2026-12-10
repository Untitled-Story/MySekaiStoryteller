//! Shared HTTP client setup.

/// A client builder that also works on Android.
///
/// reqwest verifies certificates through `rustls-platform-verifier`, which on Android needs a
/// Java component and an initialisation step this app does not have; without them the first
/// HTTPS request panics. On Android the bundled Mozilla root certificates are used instead.
pub fn client_builder() -> reqwest::ClientBuilder {
    let builder = reqwest::Client::builder();
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(
        webpki_root_certs::TLS_SERVER_ROOT_CERTS
            .iter()
            .filter_map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()).ok()),
    );
    builder
}
